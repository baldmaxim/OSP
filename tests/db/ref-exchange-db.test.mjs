// 20270316_ref_exchange (этап 1 плана .local/ref-exchange-plan-2026-12-09.md, только база Яндекса) на слепке схемы прода (Docker):
// «Обмен справочников» в «Администрировании» — запись книг xlsx одной транзакцией, журнал загрузок и отмена загрузки целиком.
// Слепок — Supabase-вариант, поэтому до миграции на него накатывается мини-заготовка базы Яндекса: закрытая схема osp_private
// (bypass, role_in), osp_meta.policy_roles, матпредставления реестров в закрытой схеме, охват по объектам и правило чтения файлов
// из 20270120, журналы действий 20270121, реестр СУ-10 (20270224, 20270227, 20270306), ГПР (20270313), закрытие учёток при
// чёрном списке (20261203) и закрытая схема входа с одной связью организации (osp_auth.org_links, как в 20270201).
// Проверяем:
//   • файлы: без BEGIN/COMMIT, команд psql, ролей Supabase; функции не упоминают закрытую схему входа (правило 12 проверки прав);
//     шлюз — таблица журнала только администратору на чтение, три функции вызывает администратор; подрядчику ничего;
//   • проверка для прода до миграции — FAIL, а не ошибка; после — все OK; повтор безопасен; правило чтения файлов пересобрано
//     одной веткой, прежние ветки и проверка 20270120 на месте; сбой пересборки (опорного фрагмента нет или он не один) — ошибка;
//   • права: не администратор, подрядчик, заблокированный, неодобренный, без строки ролей, без входа — 42501; администратор и
//     суперадминистратор (superadmins) проходят; журнал читает только администратор, строки загрузок под токеном не видны;
//   • запись по каждому справочнику (цены КП, цены СУ-10, контрагенты, объекты): добавление, обновление, «без изменений»,
//     «всё или ничего», expect-конфликт, ошибки строк (обязательность, длины, перечни, даты, точность, ссылки), предел 25 000;
//   • СУ-10: нормализация и названия объекта и тендера, источник по умолчанию, повтор по уникальному ключу, загрузка обмена;
//   • контрагенты: события истории (imported, field_updated, status_changed, НДС), чёрный список закрывает учётки, отмена их не открывает;
//   • отмена: возврат изменённых и удаление добавленных; конфликты перечнем без изменений (правили после, ссылаются, прежнее значение
//     недостижимо, связь организации СУ-10, ограничения, невидимые проверке); «уже удалена»; повторная отмена;
//   • файл книги: привязка, категория, чтение только администратору; регрессии правила s3_documents;
//   • круг «выгрузка → загрузка» на ненормализованных данных — «без изменений», без событий истории;
//   • код записи приводится к каноническому виду, ключ операции (operation_id) делает повтор вызова безопасным;
//   • предел времени: pre_request из миграции — 120 с вошедшему только на путях записи и отмены обмена, 30 с на любом другом пути,
//     3 с анониму, 120 с служебным; прежнее тело возвращает откат;
//   • замер: 25 000 строк по каждому виду (цены КП, цены СУ-10, контрагенты, объекты) под ролью authenticated, с request.path и
//     pre_request из миграции (предел 120 с, порог теста 60 с) и размер тела.
// Нужны Docker и psql. Люди, организации, объекты, номера и цены вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from './lib/stand.mjs'
import { candidateMigrations } from './lib/rights.mjs'

const NAME = '20270316_ref_exchange'
const file = (...p) => path.join(ROOT, ...p)
const MIGRATION = file('migration', 'yandex', `${NAME}.sql`)
const CHECK = file('migration', 'yandex', `${NAME}.check.sql`)
const BACKUP_CHECK = file('migration', 'backup', 'checks', `${NAME}.sql`)
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (text) => text.replace(/--.*$/gm, '')

const FUNCTIONS = ['ref_exchange_apply', 'ref_exchange_revert', 'ref_exchange_attach_file']
// Отслеживаемые столбцы — контракт этапов 1 и 2 (журнал, expect, values).
const TRACKED = {
  kp_rates: ['item_type', 'item_name', 'unit', 'price', 'counterparty_id', 'object_id', 'tender_id', 'rate_date', 'doc_url', 's3_document_id', 'note'],
  supply_rates: ['source_name', 'item_name', 'unit', 'price', 'object_id', 'object_label', 'tender_id', 'tender_label', 'rate_date',
    'contractor_label', 'doc_number', 'order_number', 'source_file', 'invoice_url'],
  counterparties: ['name', 'inn', 'kpp', 'legal_address', 'actual_address', 'website', 'department', 'work_type', 'status', 'vat_rate', 'vat_exempt', 'notes'],
  objects: ['name', 'address', 'status', 'description', 'developer', 'design', 'planned_start_date', 'planned_end_date', 'budget', 'total_area',
    'email', 'map_link', 'latitude', 'longitude'],
}
const TABLE = { kp_rates: ['public.kp_manual_rates', 'id'], supply_rates: ['osp_private.supply_registry_rates', 'reg_id'],
  counterparties: ['public.counterparties', 'id'], objects: ['public.objects', 'id'] }

const lit = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
const jlit = (v) => (v === null || v === undefined ? 'null' : `${lit(JSON.stringify(v))}::jsonb`)
let idCounter = 0
const newId = (prefix = 'rx') => {
  const p = [...prefix].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).padStart(8, '0').slice(-8)
  return `${p}-0000-4000-8000-${(++idCounter + 0x100).toString(16).padStart(12, '0')}`
}
const S = {} // общее состояние сценариев
const clone = (v) => JSON.parse(JSON.stringify(v))

// ── Файлы миграции, проверок, отката и шлюз (Docker не нужен) ─────────────────────────────────────────
describe('Обмен справочников: файлы миграции, проверок, отката и шлюз', () => {
  it('миграция: без BEGIN/COMMIT, команд psql, CONCURRENTLY, ролей Supabase и закрытой схемы входа; повтор безопасен', () => {
    const text = read(MIGRATION)
    const code = stripComments(text)
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im)
    assert.doesNotMatch(code, /^\s*\\/m)
    assert.doesNotMatch(code, /concurrently/i)
    assert.doesNotMatch(code, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i)
    assert.doesNotMatch(code, /CREATE TABLE (?!IF NOT EXISTS)/)
    assert.doesNotMatch(code, /CREATE FUNCTION/)
    assert.doesNotMatch(code, /\b(GRANT|REVOKE)\b/)
    // Правило 12 проверки прав (migration/target/sql/rights-check-body.sql): ни одна функция не упоминает закрытую схему входа —
    // ни в коде, ни в комментариях и сообщениях внутри тела. Проще и строже: слова нет во всём файле.
    assert.doesNotMatch(text, /osp_auth/, 'закрытая схема входа в файле миграции не упоминается')
    assert.doesNotMatch(text, /osp_vault/)
    // Служебные (SECURITY DEFINER) — только три функции public, у каждой отметка пропуска и фиксированный search_path.
    const chunks = text.split(/^(?=CREATE OR REPLACE FUNCTION )/m).filter((c) => c.startsWith('CREATE OR REPLACE FUNCTION '))
    const defs = chunks.map((c) => [c, /^CREATE OR REPLACE FUNCTION ((?:public|osp_private)\.\w+)\(/.exec(c)?.[1]])
    assert.equal(defs.filter(([, fn]) => fn?.startsWith('public.')).length, 3)
    // Начало запроса шлюза (osp_private.pre_request) — прежнее тело без SET и отметки пропуска: правит только выбор предела времени.
    const pre = defs.find(([, fn]) => fn === 'osp_private.pre_request')
    assert.ok(pre, 'pre_request в миграции')
    // Сверка тела перед заменой: прежнее — из load-single-owner.sql, новое — то, что ставит CREATE OR REPLACE ниже (без учёта пробелов).
    const flatText = (s) => s.replace(/\s+/g, ' ').trim()
    const loader = read(file('migration', 'target', 'sql', 'load-single-owner.sql'))
    const loaderStart = loader.indexOf('CREATE FUNCTION osp_private.pre_request() RETURNS void LANGUAGE plpgsql AS $$') + 'CREATE FUNCTION osp_private.pre_request() RETURNS void LANGUAGE plpgsql AS $$'.length
    assert.equal(flatText(/v_old constant text := \$o\$([\s\S]*?)\$o\$;/.exec(text)[1]), flatText(loader.slice(loaderStart, loader.indexOf('$$;', loaderStart))), 'v_old — тело из load-single-owner.sql')
    assert.equal(flatText(/v_new constant text := \$n\$([\s\S]*?)\$n\$;/.exec(text)[1]),
      flatText(/CREATE OR REPLACE FUNCTION osp_private\.pre_request\(\) RETURNS void LANGUAGE plpgsql AS \$\$([\s\S]*?)\$\$;/.exec(text)[1]), 'v_new — тело нового CREATE OR REPLACE')
    assert.doesNotMatch(pre[0].slice(0, pre[0].indexOf('$$')), /SECURITY DEFINER|SET /)
    for (const [body, fn] of defs.filter(([, f]) => f !== 'osp_private.pre_request')) {
      const definer = /\bSECURITY DEFINER\b/.test(body)
      assert.equal(/SET application_name = 'osp:internal'/.test(body), definer, `${fn}: отметка пропуска у SECURITY DEFINER и только у него`)
      assert.equal(definer, fn.startsWith('public.'), `${fn}: служебные — в public, помощники — в закрытой схеме`)
      assert.match(body, /SET search_path = (public, pg_temp|pg_catalog, pg_temp)/, `${fn}: search_path`)
    }
    const allow = [...text.matchAll(/^-- osp:allow (table|rpc) (\w+) (.*)$/gm)].map((m) => `${m[1]} ${m[2]} ${m[3]}`)
    assert.deepEqual(allow.sort(), [...FUNCTIONS.map((f) => `rpc ${f} authenticated`), 'table ref_exchange_imports authenticated=select'].sort())
    // Дата — следующая свободная: такой миграции больше нет ни в одной линии.
    const same = [...fs.readdirSync(file('migration', 'yandex')), ...fs.readdirSync(file('supabase', 'migrations'))].filter((f) => f.startsWith('20270316'))
    assert.deepEqual(same.sort(), [`${NAME}.check.sql`, `${NAME}.sql`])
  })

  it('проверка для прода только читает каталог; откат не удаляет таблиц и данных', () => {
    const code = stripComments(read(BACKUP_CHECK)).replace(/'(?:[^']|'')*'/g, "''").toLowerCase()
    assert.doesNotMatch(code, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke)\b/)
    const rb = stripComments(read(ROLLBACK))
    assert.doesNotMatch(rb, /DROP TABLE/i)
    assert.doesNotMatch(rb, /DELETE FROM public\.(?!.*policy_roles)/i)
    assert.doesNotMatch(rb, /\bTRUNCATE\b/i)
    assert.match(rb, /DROP POLICY IF EXISTS ref_exchange_imports_read ON public\.ref_exchange_imports;/)
    assert.match(rb, /LIKE 'ref\\_exchange\\_%'/)
    assert.match(read(ROLLBACK), /osp_private\.policy_backup_20270316/)
  })

  it('шлюз: журнал — только чтение администратором, три функции вызывает администратор; подрядчику и анониму ничего; строки загрузок шлюзу закрыты', () => {
    const dir = file('server', 'osp-api', 'src', 'data')
    const json = (n) => JSON.parse(read(path.join(dir, n)))
    const allow = json('allow.json')
    const sections = json('db-sections.json')
    assert.deepEqual(allow.tables.ref_exchange_imports, { authenticated: ['select'] })
    assert.equal(allow.tables.ref_exchange_rows, undefined, 'строки загрузок — закрытая схема, шлюзу не открыты')
    const t = sections.tables.ref_exchange_imports
    assert.deepEqual([t.read, t.select, t.insert, t.update, t.delete], ['sensitive', 'admin', 'none', 'none', 'none'])
    assert.ok(t.why.length > 20)
    for (const f of FUNCTIONS) {
      assert.deepEqual(allow.rpc[f], ['authenticated'], `allow.json: ${f}`)
      const r = sections.rpc[f]
      assert.deepEqual([r.kind, r.read, r.call], ['write', 'sensitive', 'admin'], `db-sections.json: ${f}`)
      assert.ok(r.why.length > 20)
    }
    for (const name of ['allow-contractor.json', 'allow-self-contractor.json']) {
      if (!fs.existsSync(path.join(dir, name))) continue
      assert.doesNotMatch(read(path.join(dir, name)), /ref_exchange/, `${name}: подрядчику обмен справочников не открывается`)
    }
    assert.ok(!allow.tables.ref_exchange_imports.anon && !allow.rpc.ref_exchange_apply.includes('anon'))
  })
})

// ── База ────────────────────────────────────────────────────────────────────────────────────────────
describe('Обмен справочников: миграция на слепке схемы прода', { skip: skipReason(), timeout: 3600000 }, () => {
  let db
  let tmp
  let checkBefore = ''
  let backupBefore = ''
  let policyBefore = ''
  let preBefore = ''
  let preMd5 = ''
  let checkAfter = ''
  let backupAfter = ''
  const env = () => ({ ...process.env, PGPASSWORD: '', PGSSLMODE: 'disable' })
  const psqlArgs = () => ['-h', '127.0.0.1', '-p', String(db.port), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1']
  const TAGS = /^(BEGIN|COMMIT|ROLLBACK|SET|DO|INSERT \d+ \d+|UPDATE \d+|DELETE \d+|SELECT \d+|(ALTER|CREATE|DROP) [A-Z ]+|COMMENT|GRANT|REVOKE|RESET)$/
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
  const claims = (uid) => (uid ? { sub: uid, role: 'authenticated' } : { role: 'anon' })
  const as = (uid, text) => must(txn('osp-api', claims(uid), text)).join('\n')
  const asJson = (uid, text) => JSON.parse(as(uid, text).split('\n').filter(Boolean).at(-1))
  const asErr = (uid, text) => errOf(run(txn('osp-api', claims(uid), text)))
  // Под токеном без прав суперпользователя: правила по строкам действуют.
  const probe = (uid, text) => must(txn('osp-api', claims(uid), text, 'rx_probe')).join('\n')
  const probeErr = (uid, text) => errOf(run(txn('osp-api', claims(uid), text, 'rx_probe')))

  // Вызовы функций.
  const applySql = (kind, rows, { name = 'справочник.xlsx', total = rows.length, excluded = 0, unchanged, operation_id } = {}) =>
    `select public.ref_exchange_apply(${lit(kind)}, ${jlit({ name, rows_total: total, excluded, ...(unchanged === undefined ? {} : { unchanged }), ...(operation_id === undefined ? {} : { operation_id }) })}, ${jlit(rows)})`
  const apply = (uid, kind, rows, opts) => asJson(uid, applySql(kind, rows, opts))
  const applyErr = (uid, kind, rows, opts) => asErr(uid, applySql(kind, rows, opts))
  const revert = (uid, importId) => asJson(uid, `select public.ref_exchange_revert(${lit(importId)})`)
  const revertErr = (uid, importId) => asErr(uid, `select public.ref_exchange_revert(${lit(importId)})`)

  // Выборка текущих значений — как её видит клиент через шлюз (expect).
  const keyOf = (kind) => TABLE[kind][1]
  const rowSql = (kind, id) => `from ${TABLE[kind][0]} t where t.${keyOf(kind)} = ${lit(id)}`
  const expectOf = (kind, id) => internalJson(`select jsonb_build_object(${TRACKED[kind].map((c) => `'${c}', t.${c}`).join(', ')}) ${rowSql(kind, id)}`)
  const rowOf = (kind, id) => internalJson(`select to_jsonb(t) ${rowSql(kind, id)}`)
  const upd = (kind, id, values) => ({ op: 'update', id, values, expect: expectOf(kind, id) })
  const ins = (values) => ({ op: 'insert', values })
  const count = (table, where = 'true') => Number(internal(`select count(*) from ${table} where ${where}`))
  const journalOf = (importId) => internalJson(`select coalesce(jsonb_agg(to_jsonb(j) order by j.row_n), '[]'::jsonb) from osp_private.ref_exchange_rows j where j.import_id = ${lit(importId)}`)
  const importOf = (importId) => internalJson(`select to_jsonb(i) from public.ref_exchange_imports i where i.id = ${lit(importId)}`)
  const world = () => internal(`select (select count(*) from public.ref_exchange_imports) || '|' || (select count(*) from osp_private.ref_exchange_rows) || '|' ||
    (select count(*) from public.kp_manual_rates) || '|' || (select count(*) from osp_private.supply_registry_rates) || '|' ||
    (select count(*) from public.supply_registry_imports) || '|' || (select count(*) from public.counterparties) || '|' ||
    (select count(*) from public.objects) || '|' || (select count(*) from public.counterparty_audit_log)`)
  const events = (cp) => internalJson(`select coalesce(jsonb_agg(jsonb_build_object('type', event_type, 'field', field_name, 'old', old_value, 'new', new_value, 'desc', description)
    order by changed_at, id), '[]'::jsonb) from public.counterparty_audit_log where counterparty_id = ${lit(cp)}`)
  const today = () => internal(`select (now() AT TIME ZONE 'Europe/Moscow')::date`)
  const shiftDays = (n) => internal(`select (now() AT TIME ZONE 'Europe/Moscow')::date + ${n}`)

  // Синтетика.
  const P = {}
  const O = {}
  const C = {}
  const seed = {
    role(key, perms = {}, { scoped = false } = {}) {
      internal(`INSERT INTO public.roles (key, label, object_scoped) VALUES (${lit(key)}, ${lit(`Тест: ${key}`)}, ${scoped})
        ON CONFLICT (key) DO UPDATE SET object_scoped = EXCLUDED.object_scoped;
        DELETE FROM public.role_permissions WHERE role = ${lit(key)};
        ${Object.entries(perms).map(([section, kind]) => `INSERT INTO public.role_permissions (role, section, can_view, can_edit) VALUES (${lit(key)}, ${lit(section)}, true, ${kind === 'edit'});`).join('\n')}`)
      return key
    },
    user({ role, perms = {}, objectIds = [], counterparty = null, approved = true, blocked = false, fullName = 'Тестов Т. Т.', selfRegistered = false }) {
      const id = newId('usr')
      seed.role(role, perms)
      internal(`INSERT INTO public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, counterparty_id, object_ids, self_registered)
        VALUES (${lit(id)}, ${lit(role)}, ${approved && !blocked}, ${blocked}, ${lit(fullName)}, ${lit(`u${idCounter}@example.invalid`)}, ${lit(counterparty)},
                array[${objectIds.map(lit).join(',')}]::uuid[], ${selfRegistered})`)
      return id
    },
    admin(fullName = 'Админов А. А.') {
      const id = newId('adm')
      internal(`INSERT INTO public.roles (key, label) VALUES ('admin', 'Администратор') ON CONFLICT (key) DO NOTHING;
        INSERT INTO public.user_roles (user_id, role, is_approved, full_name, email) VALUES (${lit(id)}, 'admin', true, ${lit(fullName)}, ${lit(`a${idCounter}@example.invalid`)})`)
      return id
    },
    counterparty({ name = 'ООО Тест Подряд', inn = null, status = 'active', deleted = false, workType = null } = {}) {
      const id = newId('cp')
      internal(`INSERT INTO public.counterparties (id, name, inn, status, work_type, deleted_at) VALUES (${lit(id)}, ${lit(name)}, ${lit(inn)}, ${lit(status)}, ${lit(workType)}, ${deleted ? 'now()' : 'null'})`)
      return id
    },
    object({ name = 'Тест: ЖК', address = 'Тест: адрес', status = 'main_construction' } = {}) {
      const id = newId('obj')
      internal(`INSERT INTO public.objects (id, name, address, status) VALUES (${lit(id)}, ${lit(name)}, ${lit(address)}, ${lit(status)})`)
      return id
    },
    tender({ objectId = null, desc = 'Тест: работы', department = 'construction' } = {}) {
      const id = newId('tdr')
      internal(`INSERT INTO public.tenders (id, work_description, object_id, department) VALUES (${lit(id)}, ${lit(desc)}, ${lit(objectId)}, ${lit(department)})`)
      return id
    },
    workType(name) {
      internal(`INSERT INTO public.work_types (name) VALUES (${lit(name)})`)
    },
    file(ownerType, ownerId, category, fileName = 'файл.xlsx') {
      const id = newId('s3d')
      internal(`INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category)
        VALUES (${lit(id)}, ${lit(ownerType)}, ${lit(ownerId)}, ${lit(`test/${id}`)}, ${lit(fileName)}, ${lit(category)})`)
      return id
    },
    // Цена КП напрямую (расценка «вручную» с другим автором, чем загрузка обмена).
    kpRate({ counterparty, objectId = null, tenderId = null, name = 'Тест: позиция', price = 100, date = '2026-10-05', docUrl = null, fileId = null }) {
      const id = newId('kpr')
      internal(`INSERT INTO public.kp_manual_rates (id, item_type, item_name, unit, price, counterparty_id, object_id, tender_id, rate_date, doc_url, s3_document_id)
        VALUES (${lit(id)}, 'material', ${lit(name)}, 'шт', ${price}, ${lit(counterparty)}, ${lit(objectId)}, ${lit(tenderId)}, ${lit(date)}, ${lit(docUrl)}, ${lit(fileId)})`)
      return id
    },
  }
  const kpValues = (over = {}) => ({ item_type: 'material', item_name: 'Кабель ВВГнг(А)-LS 3х2,5', unit: 'м', price: 95.5, counterparty_id: C.main,
    object_id: O.main, tender_id: null, rate_date: '2026-10-05', doc_url: null, note: null, ...over })
  const supplyValues = (over = {}) => ({ source_name: 'Счета', item_name: 'Арматура А500С d12', unit: 'т', price: 61500, object_id: O.main, rate_date: '2026-10-05', ...over })
  const cpValues = (over = {}) => ({ name: 'ООО Тест Загрузка', inn: '7700001001', kpp: '770001001', legal_address: 'Москва, Тестовая, 1', status: 'active', ...over })
  const objValues = (over = {}) => ({ name: 'Тест: ЖК Загрузка', address: 'Москва, Тестовая, 2', ...over })

  // Учётка владельца без прав суперпользователя и без обхода правил: на ней правила по строкам действуют (на проде единственная
  // учётка-владелец с FORCE RLS). Всем таблицам, которые читают и пишут функции, выдан пропуск служебных операций. Вызывается после
  // каждого применения миграции (создание функций выдаёт владельца заново).
  const handOver = () => psqlAt(db.port, `
    DO $o$ DECLARE t record; f record; BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rx_owner') THEN
        CREATE ROLE rx_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;
        GRANT USAGE, CREATE ON SCHEMA public, osp_private TO rx_owner;
        GRANT USAGE ON SCHEMA auth, osp_meta TO rx_owner;
      END IF;
      -- Закрытая схема входа принадлежит владельцу (на проде — единственная учётка, выдач нет), правило «только своя отметка» действует и на него.
      ALTER SCHEMA osp_auth OWNER TO rx_owner;
      ALTER TABLE osp_auth.org_links OWNER TO rx_owner;
      FOR t IN SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'osp_private') AND c.relrowsecurity LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = format('%I.%I', t.nspname, t.relname)::regclass AND p.polname = 'osp_internal') THEN
          EXECUTE format('CREATE POLICY osp_internal ON %I.%I FOR ALL TO PUBLIC USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()))', t.nspname, t.relname);
        END IF;
        EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', t.nspname, t.relname);
      END LOOP;
      GRANT ALL ON ALL TABLES IN SCHEMA public, osp_private, auth, osp_meta TO rx_owner;
      GRANT ALL ON ALL SEQUENCES IN SCHEMA public, osp_private TO rx_owner;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public, auth, osp_private TO rx_owner;
      FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
               WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'ref\\_exchange\\_%' LOOP
        EXECUTE format('ALTER FUNCTION %s OWNER TO rx_owner', f.sig);
      END LOOP;
    END $o$;`)

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-rx-db-'))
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
    preBefore = psqlAt(db.port, `select pg_get_functiondef('osp_private.pre_request()'::regprocedure)`)
    preMd5 = psqlAt(db.port, `select md5(pg_get_functiondef('osp_private.pre_request()'::regprocedure))`)
    policyBefore = psqlAt(db.port, `select pg_get_expr(polqual, polrelid) from pg_policy where polrelid = 'public.s3_documents'::regclass and polname = 'portal_employee_all'`)
    backupBefore = psqlAt(db.port, null, { file: BACKUP_CHECK })
    checkBefore = psqlAt(db.port, null, { file: CHECK })
    psqlAt(db.port, null, { file: MIGRATION })
    // Проверки — до выдач тестового владельца (на проде выдач нет вообще): «выдач нет» — часть проверки.
    for (const searchPath of ['public', '"$user", public']) {
      const out = must(`SET search_path = ${searchPath};\nSET application_name = 'osp:internal';\n${read(CHECK)}`).join('\n')
      checkAfter += `${out}\n`
    }
    backupAfter = psqlAt(db.port, null, { file: BACKUP_CHECK })
    handOver()
    // Пробная учётка без прав суперпользователя: правила по строкам действуют (как на вошедшем через шлюз).
    psqlAt(db.port, `
      CREATE ROLE rx_probe NOLOGIN IN ROLE authenticated;
      GRANT USAGE ON SCHEMA public, auth, osp_private TO rx_probe;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.ref_exchange_imports, osp_private.ref_exchange_rows, public.s3_documents TO rx_probe;
      GRANT SELECT ON public.dp_requests, public.doc_check_requests, public.tasks, public.contracts, public.user_roles TO rx_probe;`)

    O.main = seed.object({ name: 'Тест: ЖК Основной' })
    O.other = seed.object({ name: 'Тест: ЖК Другой' })
    C.main = seed.counterparty({ name: 'ООО Тест Основной', inn: '7700000001' })
    C.second = seed.counterparty({ name: 'ООО Тест Второй', inn: '7700000002' })
    P.admin = seed.admin()
    P.admin2 = seed.admin('Админова Б. Б.')
    P.super = newId('sup')
    internal(`INSERT INTO public.superadmins (user_id, note) VALUES (${lit(P.super)}, 'тест: суперадминистратор без строки ролей')`)
    P.emp = seed.user({ role: 'rx_emp', perms: { rates_registry: 'edit', contracts: 'view', counterparties: 'edit', objects: 'edit' } })
    P.noRights = seed.user({ role: 'rx_none', perms: {} })
    P.contractor = seed.user({ role: 'contractor', counterparty: C.second })
    P.blockedAdmin = seed.user({ role: 'admin', blocked: true })
    P.pendingAdmin = seed.user({ role: 'admin', approved: false })
    P.unknown = newId('usr')
  })
  after(() => {
    db?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('проверка для прода: до миграции — FAIL, а не ошибка; после — все OK (и .check.sql миграции); повтор миграции безопасен', () => {
    for (const out of [backupBefore, checkBefore]) {
      assert.match(out, /^FAIL /m)
      assert.ok(out.split('\n').every((l) => /^(OK|FAIL) /.test(l)), out)
    }
    assert.doesNotMatch(backupAfter, /^FAIL/m, backupAfter)
    assert.equal(backupAfter.split('\n').filter((l) => l.startsWith('OK ')).length, 5, backupAfter)
    assert.doesNotMatch(checkAfter, /^FAIL/m, checkAfter)
    assert.equal(checkAfter.split('\n').filter((l) => l.startsWith('OK ')).length, 18, checkAfter)
    const policyAfter = sql(`select pg_get_expr(polqual, polrelid) from pg_policy where polrelid = 'public.s3_documents'::regclass and polname = 'portal_employee_all'`)
    psqlAt(db.port, null, { file: MIGRATION })
    assert.doesNotMatch(psqlAt(db.port, null, { file: BACKUP_CHECK }), /^FAIL/m)
    handOver()
    assert.equal(sql(`select pg_get_expr(polqual, polrelid) from pg_policy where polrelid = 'public.s3_documents'::regclass and polname = 'portal_employee_all'`), policyAfter, 'правило при повторе не меняется')
    // Прежний текст правила сохранён один раз и равен тексту до миграции (повтор копию не перезаписывает).
    assert.equal(sql(`select count(*) from osp_private.policy_backup_20270316`), '2', 'копии: правило файлов и тело pre_request — по одной')
    assert.equal(sql(`select qual from osp_private.policy_backup_20270316 where table_name = 's3_documents' and policy_name = 'portal_employee_all'`), policyBefore)
  })

  it('правило чтения файлов: одна ветка «только администратор» перед kp_manual_rate; прежние ветки и проверка 20270120 на месте', () => {
    const one = (text) => text.replace(/\s+/g, ' ')
    const before = one(policyBefore)
    const afterText = one(sql(`select pg_get_expr(polqual, polrelid) from pg_policy where polrelid = 'public.s3_documents'::regclass and polname = 'portal_employee_all'`))
    const branch = /WHEN 'ref_exchange'::text THEN \( SELECT (?:public\.)?is_admin\(\) AS is_admin\) WHEN 'kp_manual_rate'::text THEN/
    assert.equal(afterText.match(/WHEN 'ref_exchange'::text/g).length, 1)
    assert.match(afterText, branch)
    assert.equal(before.includes('ref_exchange'), false)
    // Все остальное — без изменений: после удаления вставленной ветки текст тот же.
    assert.equal(afterText.replace(/WHEN 'ref_exchange'::text THEN \( SELECT (?:public\.)?is_admin\(\) AS is_admin\) /, ''), before)
    // Проверка 20270120 (пункт про s3_documents) проходит повторно: строки файлов — «видит владельца».
    const out = must(`SET application_name = 'osp:internal';\n${read(file('migration', 'yandex', '20270120_object_scope_files.check.sql'))}`).join('\n')
    assert.match(out, /^OK строки файлов: сотрудник видит файл, только если видит владельца$/m)
    // Правило по-прежнему обёрнуто пропуском и ролью из токена (правило 4 проверки прав).
    assert.match(afterText, /^CASE WHEN \( SELECT osp_private\.bypass\(\) AS bypass\) THEN true ELSE \(\( SELECT osp_private\.role_in\(/)
    assert.equal(sql(`select count(*) from pg_policies where schemaname = 'public' and tablename = 's3_documents' and policyname = 'portal_employee_all'`), '1')
  })

  it('сбой пересборки правила: нет опорного фрагмента или он не один — ошибка, правило не меняется; ветка уже есть — ничего не делает', () => {
    const migration = read(MIGRATION)
    const block = migration.slice(migration.indexOf('DO $ref_s3$'), migration.indexOf('$ref_s3$;', migration.indexOf('DO $ref_s3$')) + '$ref_s3$;'.length)
    const original = sql(`select qual from osp_private.policy_backup_20270316 where table_name = 's3_documents'`)
    const current = sql(`select pg_get_expr(polqual, polrelid) from pg_policy where polrelid = 'public.s3_documents'::regclass and polname = 'portal_employee_all'`)
    const anchor = "WHEN 'kp_manual_rate'::text THEN"
    const restore = (qual) => `ALTER POLICY portal_employee_all ON public.s3_documents USING (${qual});`
    const flat = (text) => text.replace(/\s+/g, ' ')
    // 0 раз.
    let r = run(`BEGIN;\n${restore(flat(original).replace(anchor, "WHEN 'x_other'::text THEN"))}\n${block}\nROLLBACK;`)
    assert.match(errOf(r).message, /опорный фрагмент встречается 0 раз/)
    // 2 раза.
    r = run(`BEGIN;\n${restore(flat(original).replace(anchor, `${anchor} true ${anchor}`))}\n${block}\nROLLBACK;`)
    assert.match(errOf(r).message, /опорный фрагмент встречается 2 раз/)
    // Текст правила не пересобирается: пробелы внутри строковых литералов остаются как были (раньше весь текст схлопывался).
    const spaced = must(`BEGIN;\n${restore(original.replace(anchor, `WHEN 'x  y'::text THEN false ${anchor}`))}\nDELETE FROM osp_private.policy_backup_20270316;\n${block}
      select pg_get_expr(polqual, polrelid) from pg_policy where polrelid = 'public.s3_documents'::regclass and polname = 'portal_employee_all';\nROLLBACK;`).join('\n')
    assert.match(spaced, /WHEN 'x  y'::text THEN false/, 'литерал с двумя пробелами цел')
    assert.match(spaced, /WHEN 'ref_exchange'::text THEN \( SELECT (public\.)?is_admin\(\) AS is_admin\)\s+WHEN 'kp_manual_rate'::text THEN/)
    // Ветка уже есть: блок ничего не делает (правило в транзакции то же, что и в базе).
    const same = must(`BEGIN;\n${block}\nselect pg_get_expr(polqual, polrelid) from pg_policy where polrelid = 'public.s3_documents'::regclass and polname = 'portal_employee_all';\nROLLBACK;`).join('\n')
    assert.equal(same, current)
    // Исходный текст из копии: блок собирает ту же ветку заново (откат правила и повторное применение).
    const rebuilt = must(`BEGIN;\n${restore(original)}\nDELETE FROM osp_private.policy_backup_20270316;\n${block}\nselect pg_get_expr(polqual, polrelid) from pg_policy where polrelid = 'public.s3_documents'::regclass and polname = 'portal_employee_all';\nROLLBACK;`).join('\n')
    assert.equal(flat(rebuilt), flat(current))
    assert.equal(sql(`select count(*) from osp_private.policy_backup_20270316`), '2', 'откат транзакции — копии на месте')
  })

  it('права: не администратор, подрядчик, заблокированный, неодобренный, без строки ролей, без входа — 42501; администратор и суперадминистратор проходят', () => {
    const rows = [ins(cpValues({ name: 'ООО Права не хватает', inn: null, kpp: null }))]
    const callAs = (uid, text) => run(txn('osp-api', uid === 'none' ? null : claims(uid), text))
    const calls = {
      apply: (uid) => callAs(uid, applySql('counterparties', rows)),
      revert: (uid) => callAs(uid, `select public.ref_exchange_revert(${lit(newId('imp'))})`),
      attach: (uid) => callAs(uid, `select public.ref_exchange_attach_file(${lit(newId('imp'))}, ${lit(newId('doc'))})`),
    }
    const w = world()
    for (const [fn, call] of Object.entries(calls)) {
      for (const uid of [P.emp, P.noRights, P.contractor, P.blockedAdmin, P.pendingAdmin, P.unknown, 'none']) {
        const e = errOf(call(uid))
        assert.equal(e.code, '42501', `${fn} от ${uid}`)
        assert.match(e.message, /^(Нужен вход|(Загрузка|Отмена загрузки|Файл к загрузке) .*администратор)/, fn)
      }
    }
    assert.equal(world(), w, 'отказы ничего не записали')
    // Администратор и суперадминистратор (запись в superadmins без строки ролей) проходят; запись, как у всех, — через журнал.
    const adm = apply(P.admin, 'counterparties', [])
    const sup = apply(P.super, 'counterparties', [])
    for (const r of [adm, sup]) assert.deepEqual([r.added, r.updated, r.unchanged], [0, 0, 0])
    assert.equal(importOf(adm.import_id).created_by_name, 'Админов А. А.')
    assert.equal(importOf(sup.import_id).created_by_name, 'Администратор', 'суперадминистратор без строки ролей — имя по умолчанию')
    assert.equal(importOf(sup.import_id).created_by, P.super)
    assert.equal(revert(P.super, sup.import_id).ok, true)
    assert.equal(revert(P.admin, adm.import_id).ok, true)
  })

  it('журнал и строки загрузок: журнал читает только администратор; под токеном нельзя записать, изменить, удалить; строки загрузок не видны', () => {
    const r = apply(P.admin, 'counterparties', [ins(cpValues({ name: 'ООО Журнал', inn: null, kpp: null }))])
    S.jr = r.import_id
    // Читают: администратор (роль admin) и суперадминистратор; сотрудник, подрядчик, без строки ролей, без токена — нет.
    for (const uid of [P.admin, P.admin2, P.super]) assert.equal(probe(uid, `select count(*) from public.ref_exchange_imports where id = ${lit(S.jr)}`), '1', uid)
    for (const uid of [P.emp, P.noRights, P.contractor, P.blockedAdmin, P.pendingAdmin, P.unknown, null]) {
      assert.equal(probe(uid, `select count(*) from public.ref_exchange_imports`), '0', `журнал: ${uid}`)
      assert.equal(probe(uid, `select count(*) from osp_private.ref_exchange_rows`), '0', `строки загрузок: ${uid}`)
    }
    for (const uid of [P.admin, P.super, P.emp]) {
      assert.equal(probe(uid, `select count(*) from osp_private.ref_exchange_rows`), '0', `строки загрузок закрыты и администратору под токеном: ${uid}`)
      const e = probeErr(uid, `insert into public.ref_exchange_imports (kind, file_name) values ('objects', 'x.xlsx')`)
      assert.equal(e.code, '42501', uid)
      assert.match(e.message, /row-level security/)
      assert.equal(probe(uid, `with u as (update public.ref_exchange_imports set status = 'reverted', reverted_at = now() where id = ${lit(S.jr)} returning 1) select count(*) from u`), '0')
      assert.equal(probe(uid, `with d as (delete from public.ref_exchange_imports where id = ${lit(S.jr)} returning 1) select count(*) from d`), '0')
      assert.equal(probeErr(uid, `insert into osp_private.ref_exchange_rows (import_id, row_n, kind, row_id, action, after) values (${lit(S.jr)}, 1, 'objects', 'x', 'insert', '{}')`).code, '42501')
    }
    assert.equal(importOf(S.jr).status, 'applied')
    assert.equal(revert(P.admin, S.jr).ok, true)
  })

  it('предел 25 000 строк и разбор входа: 25 001 строка — ref_exchange_limit; неверный вид, строки, файл — 22023; ничего не записано', () => {
    const w = world()
    const e = applyErr(P.admin, 'objects', Array.from({ length: 25001 }, () => ({ op: 'insert', values: {} })))
    assert.deepEqual([e.code, /^ref_exchange_limit: /.test(e.message)], ['22023', true])
    for (const [kind, rows, opts, re] of [
      ['unknown', [], undefined, /неизвестный справочник/],
      ['objects', [], { name: '   ' }, /имя файла/],
      ['objects', [], { name: 'я'.repeat(501) }, /имя файла/],
    ]) {
      const err = applyErr(P.admin, kind, rows, opts)
      assert.equal(err.code, '22023')
      assert.match(err.message, re)
    }
    assert.match(asErr(P.admin, `select public.ref_exchange_apply('objects', '{"name": "x.xlsx", "rows_total": "1", "excluded": 0}', '[]')`).message, /целые числа/)
    assert.match(asErr(P.admin, `select public.ref_exchange_apply('objects', '{"name": "x.xlsx", "rows_total": 1, "excluded": -1}', '[]')`).message, /целые числа/)
    assert.match(asErr(P.admin, `select public.ref_exchange_apply('objects', '{"name": "x.xlsx", "rows_total": 1, "excluded": 0}', '{}')`).message, /массивом/)
    assert.match(asErr(P.admin, `select public.ref_exchange_apply('objects', '[]', '[]')`).message, /объектом/)
    // unchanged: целое от 0 до rows_total.
    for (const bad of ['"3"', '-1', '1.5', '11', 'true']) {
      const e = asErr(P.admin, `select public.ref_exchange_apply('objects', '{"name": "x.xlsx", "rows_total": 10, "excluded": 0, "unchanged": ${bad}}', '[]')`)
      assert.deepEqual([e.code, e.message], ['22023', 'ref_exchange: unchanged — целое число от 0 до rows_total'], bad)
    }
    // Ровно 25 000 принимается — это проверяет замер ниже (предел включительный).
    assert.equal(world(), w)
  })

  // ── Цены КП подрядчиков ─────────────────────────────────────────────────────────────────────────
  describe('цены КП подрядчиков (kp_manual_rates)', () => {
    it('добавление: поля нормализуются как у триггера, журнал и строки загрузки — «стало» из самой строки; автор — вошедший', () => {
      const r = apply(P.admin, 'kp_rates', [
        ins(kpValues({ item_name: '  Кабель   ВВГнг(А)-LS  3х2,5 ', unit: ' м ', doc_url: 'https://disk.example/s/1', note: '  примечание  ' })),
        ins(kpValues({ item_type: 'work', item_name: 'Монтаж лотка', unit: null, price: 12, object_id: null, tender_id: null, rate_date: today(), doc_url: '\\\\fs\\Расценки\\кп.pdf' })),
        ins({ item_type: 'material', item_name: 'Только обязательное', price: 1, counterparty_id: C.main, rate_date: '2026-10-01' }),
      ], { name: 'цены-кп.xlsx', total: 7, excluded: 2, unchanged: 2 })
      assert.deepEqual([r.added, r.updated, r.unchanged], [3, 0, 2], 'unchanged — из описания файла: такие строки в p_rows не приходят')
      const imp = importOf(r.import_id)
      assert.deepEqual([imp.kind, imp.file_name, imp.rows_total, imp.added, imp.updated, imp.unchanged, imp.excluded, imp.status, imp.created_by, imp.created_by_name, imp.s3_document_id, imp.reverted_at],
        ['kp_rates', 'цены-кп.xlsx', 7, 3, 0, 2, 2, 'applied', P.admin, 'Админов А. А.', null, null])
      const j = journalOf(r.import_id)
      assert.deepEqual(j.map((x) => [x.row_n, x.kind, x.action, x.before]), [[1, 'kp_rates', 'insert', null], [2, 'kp_rates', 'insert', null], [3, 'kp_rates', 'insert', null]])
      assert.deepEqual(Object.keys(j[0].after).sort(), [...TRACKED.kp_rates].sort(), 'только отслеживаемые столбцы вида')
      assert.equal(j[0].after.item_name, 'Кабель ВВГнг(А)-LS 3х2,5')
      assert.equal(j[0].after.unit, 'м')
      assert.equal(j[0].after.note, 'примечание')
      assert.equal(j[0].after.price, 95.5)
      assert.equal(j[0].after.doc_url, 'https://disk.example/s/1')
      assert.equal(j[1].after.doc_url, '\\\\fs\\Расценки\\кп.pdf')
      assert.equal(j[1].after.unit, null)
      assert.deepEqual(j[2].after, { item_type: 'material', item_name: 'Только обязательное', unit: null, price: 1, counterparty_id: C.main, object_id: null,
        tender_id: null, rate_date: '2026-10-01', doc_url: null, s3_document_id: null, note: null })
      for (const x of j) assert.deepEqual(expectOf('kp_rates', x.row_id), x.after, 'стало = то, что в таблице')
      assert.equal(rowOf('kp_rates', j[0].row_id).created_by_name, 'Админов А. А.')
    })

    it('обновление: «было» снято FOR UPDATE, «стало» — после триггера; только изменённые поля; «без изменений» (в т. ч. с пробелами) — без записи', () => {
      const id = rowKp()
      const e0 = expectOf('kp_rates', id)
      const r = apply(P.admin, 'kp_rates', [
        upd('kp_rates', id, { price: 120.25, item_name: '  Кабель  ВВГ ', note: 'новое' }),
        upd('kp_rates', rowKp({ name: 'Без изменений 1', price: 10 }), { price: 10, item_name: ' Без  изменений 1 ', unit: ' шт ' }),
        upd('kp_rates', rowKp({ name: 'Без изменений 2' }), {}),
      ], { unchanged: 1 })
      assert.deepEqual([r.added, r.updated, r.unchanged], [0, 1, 3], 'присланная 1 и две строки, которые после нормализации ничего не меняют')
      assert.equal(importOf(r.import_id).unchanged, 3)
      const j = journalOf(r.import_id)
      assert.equal(j.length, 1, 'журнал строк — только изменённые')
      assert.deepEqual([j[0].action, j[0].row_id, j[0].before], ['update', id, e0])
      assert.deepEqual(j[0].after, { ...e0, price: 120.25, item_name: 'Кабель ВВГ', note: 'новое' })
      assert.deepEqual(expectOf('kp_rates', id), j[0].after)
      assert.equal(rowOf('kp_rates', id).updated_by, P.admin)
    })

    it('новая ссылка на документ открепляет файл (s3_document_id = NULL), строка файла остаётся; отмена возвращает привязку', () => {
      const id0 = rowKp({ name: 'Строка с файлом' })
      const file = seed.file('general', id0, 'kp_manual_rate', 'кп.pdf')
      internal(`update public.kp_manual_rates set s3_document_id = ${lit(file)} where id = ${lit(id0)}`)
      const before = expectOf('kp_rates', id0)
      assert.equal(before.s3_document_id, file)
      const r = apply(P.admin, 'kp_rates', [upd('kp_rates', id0, { doc_url: 'https://disk.example/s/2' })])
      const row = expectOf('kp_rates', id0)
      assert.deepEqual([row.doc_url, row.s3_document_id], ['https://disk.example/s/2', null])
      assert.equal(count('public.s3_documents', `id = ${lit(file)}`), 1, 'строку файла не удаляли')
      const j = journalOf(r.import_id)[0]
      assert.deepEqual([j.before.s3_document_id, j.after.s3_document_id, j.before.doc_url, j.after.doc_url], [file, null, null, 'https://disk.example/s/2'])
      // «Файл в портале» не трогаем: значения нет в values — файл на месте. Явный null открепляет файл без ссылки.
      const id1 = rowKp({ name: 'Строка с файлом 2' })
      const file1 = seed.file('general', id1, 'kp_manual_rate')
      internal(`update public.kp_manual_rates set s3_document_id = ${lit(file1)} where id = ${lit(id1)}`)
      assert.equal(apply(P.admin, 'kp_rates', [upd('kp_rates', id1, { price: 77 })]).updated, 1)
      assert.equal(expectOf('kp_rates', id1).s3_document_id, file1)
      assert.equal(apply(P.admin, 'kp_rates', [upd('kp_rates', id1, { s3_document_id: null })]).updated, 1)
      assert.equal(expectOf('kp_rates', id1).s3_document_id, null)
      // Отмена первой загрузки возвращает файл (строка файла жива).
      assert.deepEqual(revert(P.admin, r.import_id), { ok: true, removed: 0, restored: 1, already_gone: 0 })
      assert.deepEqual(expectOf('kp_rates', id0), before)
    })

    it('expect: запись изменили после проверки — 40001 ref_exchange_stale, весь файл откатывается', () => {
      const a = rowKp({ name: 'Гонка А' })
      const b = rowKp({ name: 'Гонка Б' })
      const rows = [ins(kpValues({ item_name: 'Не должна записаться' })), upd('kp_rates', a, { price: 1.5 }), upd('kp_rates', b, { price: 2.5 })]
      internal(`update public.kp_manual_rates set note = 'правили после проверки' where id = ${lit(b)}`)
      const w = world()
      const e = applyErr(P.admin, 'kp_rates', rows)
      assert.equal(e.code, '40001')
      assert.equal(e.message, `ref_exchange_stale: ${b}: запись изменена после проверки`)
      assert.equal(world(), w, 'вставка и обновление первой строки откатились')
      assert.equal(expectOf('kp_rates', a).price, 100)
      // Число в expect сравнивается по значению (100 = 100.00), uuid — без учёта регистра.
      const ok = apply(P.admin, 'kp_rates', [{ ...upd('kp_rates', a, { price: 3 }), expect: { ...expectOf('kp_rates', a), price: 100, counterparty_id: C.main.toUpperCase() } }])
      assert.equal(ok.updated, 1)
    })

    it('всё или ничего: ошибка в последней строке — ничего не записано; код записи не найден, повторяется, испорчен — ошибка строки', () => {
      const a = rowKp({ name: 'Всё или ничего' })
      const w = world()
      const e = applyErr(P.admin, 'kp_rates', [ins(kpValues({ item_name: 'Первая' })), upd('kp_rates', a, { price: 5 }), ins(kpValues({ price: -1 }))])
      assert.deepEqual([e.code, e.message], ['22023', 'ref_exchange_row: 3: «Цена за ед. с НДС, ₽»: число вне допустимых пределов'])
      assert.equal(world(), w)
      assert.equal(expectOf('kp_rates', a).price, 100)
      const missing = { op: 'update', id: newId('kpr'), values: { price: 1 }, expect: expectOf('kp_rates', a) }
      assert.deepEqual(pickErr(applyErr(P.admin, 'kp_rates', [missing])), ['22023', 'ref_exchange_row: 1: запись с таким кодом не найдена'])
      assert.deepEqual(pickErr(applyErr(P.admin, 'kp_rates', [{ ...missing, id: 'не-код' }])), ['22023', 'ref_exchange_row: 1: запись с таким кодом не найдена'])
      assert.deepEqual(pickErr(applyErr(P.admin, 'kp_rates', [upd('kp_rates', a, { price: 6 }), ins(kpValues()), upd('kp_rates', a.toUpperCase(), { price: 7 })])),
        ['22023', 'ref_exchange_row: 3: код записи повторяется в файле'])
      assert.deepEqual(pickErr(applyErr(P.admin, 'kp_rates', [{ op: 'merge', values: {} }])), ['22023', 'ref_exchange_row: 1: op — insert или update'])
      assert.deepEqual(pickErr(applyErr(P.admin, 'kp_rates', [5])), ['22023', 'ref_exchange_row: 1: строка — объектом'])
      assert.equal(world(), w)
    })

    it('проверка строки заново: обязательность, длины, перечни, даты, точность чисел, ссылки, неизвестные и чужие поля', () => {
      C.deleted ??= seed.counterparty({ name: 'ООО Удалённый подрядчик', deleted: true })
      C.deletedTender ??= (() => { const t = seed.tender({}); internal(`update public.tenders set deleted_at = now() where id = ${lit(t)}`); return t })()
      const cases = [
        [{ item_type: 'service' }, /«Вид»: недопустимое значение/],
        [{ item_type: null }, /«Вид»: не заполнено/],
        [{ item_name: '   ' }, /«Наименование»: не заполнено/],
        [{ item_name: 'я'.repeat(1001) }, /«Наименование»: длиннее 1000 знаков/],
        [{ unit: 'я'.repeat(51) }, /«Ед\. изм\.»: длиннее 50 знаков/],
        [{ price: 0 }, /«Цена за ед\. с НДС, ₽»: число вне допустимых пределов/],
        [{ price: 1000000000000 }, /«Цена за ед\. с НДС, ₽»: число вне допустимых пределов/],
        [{ price: 10.123 }, /«Цена за ед\. с НДС, ₽»: не больше 2 знаков после запятой/],
        [{ price: '10' }, /«Цена за ед\. с НДС, ₽»: нужно число/],
        [{ price: null }, /«Цена за ед\. с НДС, ₽»: не заполнено/],
        [{ counterparty_id: null }, /«Подрядчик»: не заполнено/],
        [{ counterparty_id: 'не-код' }, /«Подрядчик»: неверный код записи/],
        [{ counterparty_id: newId('cp') }, /«Подрядчик»: запись не найдена или удалена/],
        [{ counterparty_id: C.deleted }, /«Подрядчик»: запись не найдена или удалена/],
        [{ object_id: newId('obj') }, /«Объект»: запись не найдена или удалена/],
        [{ tender_id: newId('tdr') }, /«Тендер»: запись не найдена или удалена/],
        [{ tender_id: C.deletedTender }, /«Тендер»: запись не найдена или удалена/],
        [{ rate_date: '05.10.2026' }, /«Дата расценки»: дата — ГГГГ-ММ-ДД/],
        [{ rate_date: '2026-02-30' }, /«Дата расценки»: дата — ГГГГ-ММ-ДД/],
        [{ rate_date: null }, /«Дата расценки»: не заполнено/],
        [{ rate_date: shiftDays(2) }, /«Дата расценки»: дата из будущего/],
        [{ doc_url: 'ftp://x.example/a' }, /«Ссылка на документ»: неверный формат/],
        [{ doc_url: 'просто текст' }, /«Ссылка на документ»: неверный формат/],
        [{ doc_url: `https://x.example/${'я'.repeat(2000)}` }, /«Ссылка на документ»: длиннее 2000 знаков/],
        [{ note: 'я'.repeat(2001) }, /«Примечание»: длиннее 2000 знаков/],
        [{ s3_document_id: newId('s3d') }, /«Файл документа»: загрузка файл не привязывает/],
        [{ created_by: newId('usr') }, /неизвестное поле «created_by»/],
        [{ id: newId('kpr') }, /неизвестное поле «id»/],
      ]
      const w = world()
      for (const [over, re] of cases) {
        const e = applyErr(P.admin, 'kp_rates', [ins(kpValues()), ins(kpValues(over))])
        assert.equal(e.code, '22023', JSON.stringify(over).slice(0, 80))
        assert.match(e.message, new RegExp(`^ref_exchange_row: 2: ${re.source}`), JSON.stringify(over).slice(0, 80))
      }
      assert.equal(world(), w)
      // Завтра — можно (допуск на часовой пояс), а плановые границы строк и значения-«мусор» — нет.
      const ok = apply(P.admin, 'kp_rates', [ins(kpValues({ rate_date: shiftDays(1), item_name: 'Завтрашняя дата' }))])
      assert.equal(ok.added, 1)
      assert.equal(revert(P.admin, ok.import_id).removed, 1)
    })

    it('ссылка, которая не меняется, не проверяется: удалённый подрядчик у строки с кодом — «без изменений»; новая ссылка на удалённого — ошибка', () => {
      const dead = seed.counterparty({ name: 'ООО Подрядчик удалён после загрузки' })
      const id = rowKp({ name: 'Расценка удалённого', counterparty: dead })
      internal(`update public.counterparties set deleted_at = now() where id = ${lit(dead)}`)
      const same = apply(P.admin, 'kp_rates', [upd('kp_rates', id, { counterparty_id: dead.toUpperCase() }), upd('kp_rates', rowKp({ name: 'Ещё одна' }), {})])
      assert.deepEqual([same.updated, same.unchanged], [0, 2])
      assert.equal(count('public.ref_exchange_imports', `id = ${lit(same.import_id)}`), 1, 'загрузка без изменений всё же записана в журнал')
      assert.equal(journalOf(same.import_id).length, 0)
      const e = applyErr(P.admin, 'kp_rates', [upd('kp_rates', id, { counterparty_id: dead, price: 5 }), upd('kp_rates', rowKp({ name: 'Другая' }), { counterparty_id: dead })])
      assert.match(e.message, /^ref_exchange_row: 2: «Подрядчик»: запись не найдена или удалена/)
    })

    it('отмена: изменённые возвращаются, добавленные удаляются; «уже удалена» — не конфликт; повторная отмена и чужие коды — ошибки', () => {
      const keep = rowKp({ name: 'Возврат', price: 50 })
      const gone = rowKp({ name: 'Удалят после загрузки', price: 60 })
      const r = apply(P.admin, 'kp_rates', [ins(kpValues({ item_name: 'Добавленная 1' })), ins(kpValues({ item_name: 'Добавленная 2' })), upd('kp_rates', keep, { price: 55, note: 'после' }), upd('kp_rates', gone, { price: 65 })])
      const j = journalOf(r.import_id)
      internal(`delete from public.kp_manual_rates where id = ${lit(gone)} or id = ${lit(j[1].row_id)}`)
      const res = revert(P.admin, r.import_id)
      assert.deepEqual(res, { ok: true, removed: 1, restored: 1, already_gone: 2 })
      assert.equal(expectOf('kp_rates', keep).price, 50)
      assert.equal(expectOf('kp_rates', keep).note, null)
      assert.equal(count('public.kp_manual_rates', `id = ${lit(j[0].row_id)}`), 0)
      const imp = importOf(r.import_id)
      assert.deepEqual([imp.status, imp.reverted_by, imp.reverted_by_name, imp.reverted_at !== null], ['reverted', P.admin, 'Админов А. А.', true])
      // Повторная отмена и неизвестная загрузка.
      assert.deepEqual([revertErr(P.admin, r.import_id).code, revertErr(P.admin, r.import_id).message], ['55000', 'ref_exchange: загрузка уже отменена'])
      assert.deepEqual([revertErr(P.admin, newId('imp')).code, revertErr(P.admin, newId('imp')).message], ['P0002', 'ref_exchange: загрузка не найдена'])
      assert.equal(revertErr(P.emp, r.import_id).code, '42501')
      // Отменённую загрузку журнал хранит: строки загрузки остались.
      assert.equal(journalOf(r.import_id).length, 4)
    })

    it('отказ отмены (правили после): строка изменена, файл приложен после загрузки, ссылка на расценку; перечень причин, ничего не меняется', () => {
      const a = rowKp({ name: 'Правили после' })
      const r = apply(P.admin, 'kp_rates', [ins(kpValues({ item_name: 'Добавлена, потом правили', price: 10 })), ins(kpValues({ item_name: 'Добавлена, потом приложили файл' })),
        ins(kpValues({ item_name: 'Добавлена, цела' })), upd('kp_rates', a, { price: 8 })])
      const j = journalOf(r.import_id)
      const f = seed.file('general', j[1].row_id, 'kp_manual_rate')
      internal(`update public.kp_manual_rates set price = 11 where id = ${lit(j[0].row_id)};
        update public.kp_manual_rates set s3_document_id = ${lit(f)} where id = ${lit(j[1].row_id)};
        update public.kp_manual_rates set note = 'правка после' where id = ${lit(a)}`)
      const w = world()
      const res = revert(P.admin, r.import_id)
      assert.equal(res.ok, false)
      assert.equal(res.total, 3)
      assert.deepEqual(res.conflicts.map((c) => c.row_id).sort(), [j[0].row_id, j[1].row_id, a].sort())
      for (const c of res.conflicts) assert.match(c.reason, /запись изменена после загрузки/)
      const byId = Object.fromEntries(res.conflicts.map((c) => [c.row_id, c.reason]))
      assert.match(byId[j[1].row_id], /используется: s3_documents 1/, 'файл с владельцем-расценкой тоже не теряется')
      assert.equal(world(), w, 'ничего не изменилось')
      assert.equal(importOf(r.import_id).status, 'applied')
      assert.equal(count('public.kp_manual_rates', `id = ${lit(j[2].row_id)}`), 1, 'целую строку тоже не тронули')
      // Исправили причины — отмена проходит.
      internal(`update public.kp_manual_rates set price = 10 where id = ${lit(j[0].row_id)};
        update public.kp_manual_rates set s3_document_id = null where id = ${lit(j[1].row_id)};
        delete from public.s3_documents where id = ${lit(f)};
        update public.kp_manual_rates set note = null where id = ${lit(a)}`)
      assert.deepEqual(revert(P.admin, r.import_id), { ok: true, removed: 3, restored: 1, already_gone: 0 })
    })

    it('отказ отмены: прежнее значение недостижимо — прежний подрядчик, объект, тендер или файл удалены', () => {
      const cp = seed.counterparty({ name: 'ООО Прежний подрядчик' })
      const ob = seed.object({ name: 'Тест: прежний объект' })
      const td = seed.tender({ desc: 'Тест: прежний тендер' })
      const f = seed.file('general', newId('kpr'), 'kp_manual_rate')
      const id = rowKp({ name: 'Недостижимое', counterparty: cp, objectId: ob, tenderId: td })
      const id2 = rowKp({ name: 'Недостижимый файл', fileId: f })
      const r = apply(P.admin, 'kp_rates', [upd('kp_rates', id, { counterparty_id: C.second, object_id: O.other, tender_id: null }), upd('kp_rates', id2, { doc_url: 'https://disk.example/s/3' })])
      internal(`delete from public.s3_documents where id = ${lit(f)}`) // у id2 после загрузки файла уже нет: ссылка прежнего значения мертва
      internal(`update public.counterparties set deleted_at = now() where id = ${lit(cp)}; delete from public.tenders where id = ${lit(td)}`)
      internal(`delete from public.objects where id = ${lit(ob)}`)
      const res = revert(P.admin, r.import_id)
      assert.equal(res.ok, false)
      const byId = Object.fromEntries(res.conflicts.map((c) => [c.row_id, c.reason]))
      // Подрядчик только перенесён в «Удалённые» (строка есть) — достижим; объект удалён физически, тендер — тоже.
      assert.match(byId[id], /прежний объект удалён/)
      assert.match(byId[id], /прежний тендер удалён/)
      assert.doesNotMatch(byId[id], /подрядчик/)
      assert.match(byId[id2], /файл документа удалён/, 'прежняя привязка файла недостижима: строки файла уже нет')
      assert.equal(count('public.ref_exchange_imports', `id = ${lit(r.import_id)} and status = 'applied'`), 1)
    })

    it('страховка: ограничение, невидимое проверке, — тот же ответ с причиной, без изменений', () => {
      const a = rowKp({ name: 'Страховка', price: 31 })
      const r = apply(P.admin, 'kp_rates', [upd('kp_rates', a, { item_name: 'Страховка после' })])
      // Другая расценка заняла прежнее имя; уникальный индекс (только в этом сценарии) проверке отмены неизвестен.
      internal(`create unique index rx_test_kp_name on public.kp_manual_rates (counterparty_id, item_name, rate_date) where item_name in ('Страховка', 'Страховка после')`)
      try {
        const other = rowKp({ name: 'Страховка', price: 32 })
        const res = revert(P.admin, r.import_id)
        assert.equal(res.ok, false)
        assert.deepEqual(res.conflicts.map((c) => c.row_id), [a])
        assert.match(res.conflicts[0].reason, /прежнее значение занято другой записью \(ограничение rx_test_kp_name\)/)
        assert.equal(expectOf('kp_rates', a).item_name, 'Страховка после', 'блок отменён целиком')
        assert.equal(importOf(r.import_id).status, 'applied')
        internal(`delete from public.kp_manual_rates where id = ${lit(other)}`)
      } finally {
        internal(`drop index if exists public.rx_test_kp_name`)
      }
      assert.equal(revert(P.admin, r.import_id).ok, true)
    })
  })

  // Служебное для сценариев КП: расценка без загрузки обмена.
  function rowKp(over = {}) {
    return seed.kpRate({ counterparty: C.main, objectId: O.main, ...over })
  }
  function pickErr(e) { return [e.code, e.message] }

  // ── Цены снабжения СУ-10 ────────────────────────────────────────────────────────────────────────
  describe('цены снабжения СУ-10 (osp_private.supply_registry_rates)', () => {
    it('добавление: источник по умолчанию, нормализация и названия объекта и тендера как у загрузки вкладки; строка загрузки СУ-10 с exchange', () => {
      O.sup = seed.object({ name: 'Тест: ЖК Снабжение' })
      C.tender = seed.tender({ objectId: O.sup, desc: 'Тест: электромонтаж' })
      const r = apply(P.admin, 'supply_rates', [
        ins(supplyValues({ source_name: '', item_name: '  Арматура   А500С  d12 ', object_id: O.sup, tender_id: C.tender, object_label: 'в файле: Снабжение', tender_label: ' № 15 ' })),
        ins(supplyValues({ source_name: 'Счета  поставщика', item_name: 'Профиль', unit: ' м ', object_id: null, object_label: 'Объект из файла  7', tender_id: null, tender_label: 'Тендер текстом',
          contractor_label: ' ООО  «Тест» ', doc_number: '4512', order_number: 'З-1', source_file: '\\\\fs\\Счета\\4512.pdf', invoice_url: 'https://disk.example/s/4512' })),
      ], { name: 'снабжение.xlsx', total: 3, excluded: 1 })
      assert.deepEqual([r.added, r.updated, r.unchanged], [2, 0, 0])
      S.supImport = r.import_id
      const j = journalOf(r.import_id)
      assert.deepEqual(j.map((x) => x.row_id), j.map((x) => rowOf('supply_rates', x.row_id).reg_id))
      assert.match(j[0].row_id, /^[0-9a-f]{32}$/)
      assert.deepEqual(Object.keys(j[0].after).sort(), [...TRACKED.supply_rates].sort())
      const [a, b] = j.map((x) => rowOf('supply_rates', x.row_id))
      assert.deepEqual([a.source_name, a.item_name, a.object_name, a.tender_desc, a.object_label, a.tender_label, a.price, a.row_no],
        ['СУ-10', 'Арматура А500С d12', 'Тест: ЖК Снабжение', 'Тест: электромонтаж', 'в файле: Снабжение', '№ 15', 61500, null])
      assert.deepEqual([b.source_name, b.unit, b.object_name, b.tender_desc, b.object_label, b.tender_label, b.contractor_label, b.invoice_url],
        ['Счета поставщика', 'м', null, null, 'Объект из файла 7', 'Тендер текстом', 'ООО «Тест»', 'https://disk.example/s/4512'])
      assert.equal(a.id.length, 36)
      assert.equal(j[0].row_id, internal(`select md5('import|' || ${lit(a.id)}::text)`), 'код записи — reg_id, он же id строки реестра')
      // Строка загрузки СУ-10 создана обменом (options.exchange), строки подвязаны к ней; «прежние загрузки» вкладки её видят.
      const sup = internalJson(`select to_jsonb(i) from public.supply_registry_imports i where i.options ->> 'exchange' = ${lit(r.import_id)}`)
      assert.deepEqual([sup.file_name, sup.options, sup.created_by, sup.created_by_name], ['снабжение.xlsx', { exchange: r.import_id }, P.admin, 'Админов А. А.'])
      assert.equal(a.import_id, sup.id)
      assert.equal(as(P.admin, `select count(*) from public.supply_rates_registry where id = ${lit(j[0].row_id)} and source_type = 'supply_import'`), '1', 'строка видна в реестре')
      assert.deepEqual(rowOfRegistry(j[0].row_id).slice(0, 3), ['СУ-10', 'Тест: ЖК Снабжение', 'Тест: электромонтаж'])
    })

    it('обновление по коду (reg_id): нормализация и пересчёт названий объекта и тендера, «без изменений», журнал «было → стало»', () => {
      const id = journalOf(S.supImport)[0].row_id
      const e0 = expectOf('supply_rates', id)
      const O2 = seed.object({ name: 'Тест: ЖК Снабжение 2' })
      const r = apply(P.admin, 'supply_rates', [
        upd('supply_rates', id, { price: 62000, object_id: O2, tender_id: null, source_name: '' , item_name: ' Арматура  А500С  d12 ' }),
        upd('supply_rates', journalOf(S.supImport)[1].row_id, { unit: 'м', source_name: 'Счета поставщика' }),
      ])
      assert.deepEqual([r.added, r.updated, r.unchanged], [0, 1, 1])
      const j = journalOf(r.import_id)
      assert.equal(j.length, 1)
      assert.deepEqual(j[0].before, e0)
      assert.deepEqual(j[0].after, { ...e0, price: 62000, object_id: O2, tender_id: null })
      const row = rowOf('supply_rates', id)
      assert.deepEqual([row.object_name, row.tender_desc, row.reg_id], ['Тест: ЖК Снабжение 2', null, id], 'названия пересчитаны, reg_id не изменился')
      assert.equal(journalOf(r.import_id)[0].row_id, id)
      S.supUpd = { importId: r.import_id, id, before: e0, O2 }
      // Переименование объекта — триггер вкладки пересчитывает название строки.
      internal(`update public.objects set name = 'Тест: ЖК Снабжение 2 (новое имя)' where id = ${lit(O2)}`)
      assert.equal(rowOf('supply_rates', id).object_name, 'Тест: ЖК Снабжение 2 (новое имя)')
    })

    it('повтор по уникальному ключу: точный повтор — ошибка строки (в файле и в реестре); обновление до чужого ключа — ошибка; прежняя загрузка цела', () => {
      const w = world()
      const e1 = applyErr(P.admin, 'supply_rates', [ins(supplyValues({ item_name: 'Повторная позиция' })), ins(supplyValues({ item_name: ' повторная   позиция ', source_name: 'счета' }))])
      assert.deepEqual(pickErr(e1), ['22023', 'ref_exchange_row: 2: такая расценка уже есть в реестре или повторяется в файле'])
      const other = journalOf(S.supImport)[1]
      const e2 = applyErr(P.admin, 'supply_rates', [ins(supplyValues({ item_name: 'Профиль', unit: 'м', object_id: null, object_label: 'Объект из файла 7', source_name: 'Счета поставщика' }))])
      assert.match(e2.message, /^ref_exchange_row: 1: такая расценка уже есть/)
      // Обновление: ключ другой строки (наименование, ед., цена, день, объект и источник).
      const mine = apply(P.admin, 'supply_rates', [ins(supplyValues({ item_name: 'Профиль', unit: 'м', object_id: null, object_label: 'Объект из файла 7', source_name: 'Счета поставщика', price: 999 }))]).import_id
      const mineId = journalOf(mine)[0].row_id
      const e3 = applyErr(P.admin, 'supply_rates', [upd('supply_rates', mineId, { price: expectOf('supply_rates', other.row_id).price })])
      assert.deepEqual(pickErr(e3), ['22023', 'ref_exchange_row: 1: такая расценка уже есть в реестре'])
      assert.equal(expectOf('supply_rates', mineId).price, 999)
      assert.equal(world().split('|').slice(0, 1).join(), String(Number(w.split('|')[0]) + 1), 'новая загрузка одна — остальные откатились')
      assert.equal(revert(P.admin, mine).removed, 1)
    })

    it('проверка строки заново: обязательность, длины, дата (с 2000 года, не из будущего), цена, ссылка на счёт — только http(s); expect-конфликт', () => {
      const cases = [
        [{ item_name: '' }, /«Наименование»: не заполнено/],
        [{ item_name: 'я'.repeat(1001) }, /«Наименование»: длиннее 1000 знаков/],
        [{ source_name: 'я'.repeat(201) }, /«Источник»: длиннее 200 знаков/],
        [{ price: 0 }, /«Цена»: число вне допустимых пределов/],
        [{ price: 1.005 }, /«Цена»: не больше 2 знаков после запятой/],
        [{ rate_date: '1999-12-31' }, /«Дата расценки»: раньше 01\.01\.2000/],
        [{ rate_date: shiftDays(2) }, /«Дата расценки»: дата из будущего/],
        [{ rate_date: null }, /«Дата расценки»: не заполнено/],
        [{ object_label: 'я'.repeat(256) }, /«Объект \(текстом\)»: длиннее 255 знаков/],
        [{ tender_label: 'я'.repeat(1001) }, /«Тендер \(текстом\)»: длиннее 1000 знаков/],
        [{ contractor_label: 'я'.repeat(501) }, /«Подрядчик по папке»: длиннее 500 знаков/],
        [{ doc_number: 'я'.repeat(201) }, /«№ документа»: длиннее 200 знаков/],
        [{ order_number: 'я'.repeat(201) }, /«№ заявки \/ заказа»: длиннее 200 знаков/],
        [{ source_file: 'я'.repeat(2001) }, /«Файл-источник»: длиннее 2000 знаков/],
        [{ invoice_url: '\\\\fs\\Счета\\1.pdf' }, /«Ссылка на счёт»: неверный формат/],
        [{ invoice_url: 'javascript:alert(1)' }, /«Ссылка на счёт»: неверный формат/],
        [{ object_id: newId('obj') }, /«Объект»: запись не найдена или удалена/],
        [{ import_id: newId('imp') }, /неизвестное поле «import_id»/],
        [{ object_name: 'Чужое имя' }, /неизвестное поле «object_name»/],
      ]
      const w = world()
      for (const [over, re] of cases) {
        const e = applyErr(P.admin, 'supply_rates', [ins(supplyValues({ item_name: 'Допустимая' })), ins(supplyValues(over))])
        assert.equal(e.code, '22023', JSON.stringify(over).slice(0, 60))
        assert.match(e.message, new RegExp(`^ref_exchange_row: 2: ${re.source}`), JSON.stringify(over).slice(0, 60))
      }
      assert.equal(world(), w)
      const id = journalOf(S.supImport)[0].row_id
      internal(`update osp_private.supply_registry_rates set doc_number = 'после проверки' where reg_id = ${lit(id)}`)
      const stale = applyErr(P.admin, 'supply_rates', [{ op: 'update', id, values: { price: 1 }, expect: { ...expectOf('supply_rates', id), doc_number: null } }])
      assert.deepEqual(pickErr(stale), ['40001', `ref_exchange_stale: ${id}: запись изменена после проверки`])
      internal(`update osp_private.supply_registry_rates set doc_number = null where reg_id = ${lit(id)}`)
    })

    it('отмена: изменённая возвращается (названия пересчитаны), добавленные удаляются, пустая загрузка СУ-10 убирается; удалённая на вкладке — «уже удалена»', () => {
      // Отмена обновления: цена, объект и название объекта возвращаются.
      const { importId, id, before, O2 } = S.supUpd
      assert.deepEqual(revert(P.admin, importId), { ok: true, removed: 0, restored: 1, already_gone: 0 })
      assert.deepEqual(expectOf('supply_rates', id), before)
      const row = rowOf('supply_rates', id)
      assert.deepEqual([row.object_name, row.tender_desc], ['Тест: ЖК Снабжение', 'Тест: электромонтаж'])
      assert.equal(count('public.objects', `id = ${lit(O2)}`), 1)
      // Отмена добавления: строки удалены, загрузка СУ-10 обмена опустела — убрана.
      const sup = internal(`select id from public.supply_registry_imports where options ->> 'exchange' = ${lit(S.supImport)}`)
      assert.deepEqual(revert(P.admin, S.supImport), { ok: true, removed: 2, restored: 0, already_gone: 0 })
      assert.equal(count('public.supply_registry_imports', `id = ${lit(sup)}`), 0)
      assert.equal(count('osp_private.supply_registry_rates', `import_id = ${lit(sup)}`), 0)
      // Загрузку удалили на вкладке СУ-10 (каскад) — отмена считает такие строки уже удалёнными и не падает.
      const r = apply(P.admin, 'supply_rates', [ins(supplyValues({ item_name: 'Удалят на вкладке 1' })), ins(supplyValues({ item_name: 'Удалят на вкладке 2' }))])
      internal(`delete from public.supply_registry_imports where options ->> 'exchange' = ${lit(r.import_id)}`)
      assert.equal(count('osp_private.supply_registry_rates', `item_name like 'Удалят на вкладке%'`), 0)
      assert.deepEqual(revert(P.admin, r.import_id), { ok: true, removed: 0, restored: 0, already_gone: 2 })
      // Новая загрузка после отмены той же книги — те же ключи свободны.
      const again = apply(P.admin, 'supply_rates', [ins(supplyValues({ item_name: 'Удалят на вкладке 1' }))])
      assert.equal(again.added, 1)
      assert.equal(revert(P.admin, again.import_id).removed, 1)
    })

    it('отказ отмены: правили после; на объект строки ссылается ГПР, узел Signal, охват сотрудника — перечень; прежний ключ занят; прежний объект удалён', () => {
      // Правили после загрузки и прежний ключ занят другой строкой.
      const base = apply(P.admin, 'supply_rates', [ins(supplyValues({ item_name: 'Ключ А', price: 10 })), ins(supplyValues({ item_name: 'Ключ Б', price: 20 }))])
      const [ka, kb] = journalOf(base.import_id)
      const r = apply(P.admin, 'supply_rates', [upd('supply_rates', ka.row_id, { price: 11 }), upd('supply_rates', kb.row_id, { item_name: 'Ключ Б (после)' })])
      // Прежний ключ ka (цена 10) занимает другая строка вне загрузки; kb правят после.
      const intruder = apply(P.admin, 'supply_rates', [ins(supplyValues({ item_name: 'Ключ А', price: 10, source_name: 'Другой источник' }))])
      internal(`update osp_private.supply_registry_rates set source_name = 'Счета' where reg_id = ${lit(journalOf(intruder.import_id)[0].row_id)}`)
      internal(`update osp_private.supply_registry_rates set doc_number = 'после' where reg_id = ${lit(kb.row_id)}`)
      const res = revert(P.admin, r.import_id)
      assert.equal(res.ok, false)
      const byId = Object.fromEntries(res.conflicts.map((c) => [c.row_id, c.reason]))
      assert.match(byId[ka.row_id], /прежнее значение занято другой строкой реестра/)
      assert.match(byId[kb.row_id], /запись изменена после загрузки/)
      assert.equal(expectOf('supply_rates', ka.row_id).price, 11, 'ничего не изменилось')
      // Прежний объект удалён.
      const dead = seed.object({ name: 'Тест: объект удалят' })
      const x = apply(P.admin, 'supply_rates', [ins(supplyValues({ item_name: 'Позиция на удаляемом объекте', object_id: dead }))])
      const xid = journalOf(x.import_id)[0].row_id
      const moved = apply(P.admin, 'supply_rates', [upd('supply_rates', xid, { object_id: O.other })])
      internal(`delete from public.objects where id = ${lit(dead)}`)
      const res2 = revert(P.admin, moved.import_id)
      assert.deepEqual(res2.conflicts.map((c) => c.reason), ['прежний объект удалён'])
    })
  })

  function rowOfRegistry(regId) {
    return as(P.admin, `select source_name || '|' || coalesce(object_name, '') || '|' || coalesce(tender_desc, '') from public.supply_rates_registry where id = ${lit(regId)}`).split('|')
  }

  // ── Контрагенты ─────────────────────────────────────────────────────────────────────────────────
  describe('контрагенты (counterparties)', () => {
    before(() => {
      for (const w of ['Монолитные работы', 'Бетонные полы', 'Кровля']) seed.workType(w)
    })

    it('добавление: статус и «без НДС» по умолчанию, виды работ нормализуются, события imported; ошибки строк — 22023 без записи', () => {
      const r = apply(P.admin, 'counterparties', [
        ins(cpValues({ name: ' ООО Тест  Новый ', inn: '7700001001', work_type: 'Кровля,  Монолитные работы , Кровля', vat_rate: 22, department: 'Основное строительство', notes: 'заметка', website: 'https://test.example' })),
        ins({ name: 'ООО Тест Минимум' }),
        ins(cpValues({ name: 'ООО Тест Чёрный', inn: '7700001003', status: 'blacklist', vat_exempt: true })),
      ], { name: 'контрагенты.xlsx' })
      assert.equal(r.added, 3)
      const j = journalOf(r.import_id)
      assert.deepEqual(Object.keys(j[0].after).sort(), [...TRACKED.counterparties].sort())
      assert.deepEqual([j[0].after.name, j[0].after.work_type, j[0].after.status, j[0].after.vat_rate, j[0].after.vat_exempt, j[0].after.department],
        ['ООО Тест  Новый', 'Кровля, Монолитные работы', 'active', 22, false, 'Основное строительство'])
      assert.deepEqual([j[1].after.status, j[1].after.vat_exempt, j[1].after.vat_rate, j[1].after.inn], ['active', false, null, null])
      assert.deepEqual([j[2].after.status, j[2].after.vat_exempt], ['blacklist', true])
      assert.equal(expectOf('counterparties', j[0].row_id).name, 'ООО Тест  Новый')
      // История — как у страницы: одно событие imported на нового контрагента.
      for (const x of j) {
        const ev = events(x.row_id)
        assert.equal(ev.length, 1)
        assert.deepEqual([ev[0].type, ev[0].field], ['imported', null])
        assert.equal(ev[0].desc, 'Загружен из Excel: контрагенты.xlsx')
      }
      assert.equal(internal(`select changed_by_name || '|' || coalesce(changed_by_role, '') from public.counterparty_audit_log where counterparty_id = ${lit(j[0].row_id)}`), 'Админов А. А.|admin')
      S.cpImport = r.import_id
    })

    it('ошибки строк: название, ИНН, КПП, статус, ставка, «Без НДС» вместе со ставкой, вид работ не из справочника, длины; ничего не записано', () => {
      const cases = [
        [{ name: '' }, /«Наименование»: не заполнено/],
        [{ name: 'я'.repeat(1001) }, /«Наименование»: длиннее 1000 знаков/],
        [{ inn: '123' }, /«ИНН»: неверный формат/],
        [{ inn: '77000010011' }, /«ИНН»: неверный формат/],
        [{ inn: '77000A0101' }, /«ИНН»: неверный формат/],
        [{ kpp: '12345678' }, /«КПП»: неверный формат/],
        [{ status: 'banned' }, /«Статус»: недопустимое значение/],
        [{ vat_rate: 101 }, /«Ставка НДС»: число вне допустимых пределов/],
        [{ vat_rate: -1 }, /«Ставка НДС»: число вне допустимых пределов/],
        [{ vat_rate: 22.123 }, /«Ставка НДС»: не больше 2 знаков после запятой/],
        [{ vat_rate: 10, vat_exempt: true }, /НДС: нельзя указать и ставку, и «Без НДС»/],
        [{ vat_exempt: 'да' }, /«Без НДС»: нужно да или нет/],
        [{ work_type: 'Кровля, Лунные работы' }, /«Виды работ»: нет в справочнике видов работ: Лунные работы/],
        [{ legal_address: 'я'.repeat(2001) }, /«Юридический адрес»: длиннее 2000 знаков/],
        [{ website: 'я'.repeat(1001) }, /«Сайт»: длиннее 1000 знаков/],
        [{ notes: 'я'.repeat(10001) }, /«Примечание»: длиннее 10000 знаков/],
        [{ counterparty_number: 5 }, /неизвестное поле «counterparty_number»/],
        [{ deleted_at: '2026-01-01' }, /неизвестное поле «deleted_at»/],
      ]
      const w = world()
      for (const [over, re] of cases) {
        const e = applyErr(P.admin, 'counterparties', [ins(cpValues({ name: 'ООО Допустимое', inn: null, kpp: null })), ins(cpValues(over))])
        assert.equal(e.code, '22023', JSON.stringify(over).slice(0, 60))
        assert.match(e.message, new RegExp(`^ref_exchange_row: 2: ${re.source}`), JSON.stringify(over).slice(0, 60))
      }
      assert.equal(world(), w)
    })

    it('обновление: события field_updated по полям, status_changed, одно событие по НДС; «без изменений» и удалённый контрагент', () => {
      const id = journalOf(S.cpImport)[0].row_id
      const e0 = expectOf('counterparties', id)
      const r = apply(P.admin, 'counterparties', [
        upd('counterparties', id, { name: 'ООО Тест Новый (переименован)', inn: '7700001099', status: 'limited', vat_rate: null, vat_exempt: true, work_type: 'Бетонные полы', notes: null, department: 'Гарантийный отдел' }),
        upd('counterparties', journalOf(S.cpImport)[1].row_id, { name: ' ООО Тест Минимум ', work_type: null }),
      ])
      assert.deepEqual([r.added, r.updated, r.unchanged], [0, 1, 1])
      const j = journalOf(r.import_id)
      assert.deepEqual(j[0].before, e0)
      assert.deepEqual(j[0].after, { ...e0, name: 'ООО Тест Новый (переименован)', inn: '7700001099', status: 'limited', vat_rate: null, vat_exempt: true, work_type: 'Бетонные полы', notes: null, department: 'Гарантийный отдел' })
      const ev = events(id).filter((x) => x.type !== 'imported')
      assert.deepEqual(ev.map((x) => `${x.type}:${x.field}`).sort(), ['field_updated:department', 'field_updated:inn', 'field_updated:name', 'field_updated:notes', 'field_updated:vat', 'field_updated:work_type', 'status_changed:status'].sort())
      const byField = Object.fromEntries(ev.map((x) => [x.field, x]))
      assert.equal(byField.name.desc, 'Наименование: ООО Тест  Новый → ООО Тест Новый (переименован)')
      assert.deepEqual([byField.name.old, byField.name.new], ['ООО Тест  Новый', 'ООО Тест Новый (переименован)'])
      assert.equal(byField.status.desc, 'Статус: Действующий → Малые суммы')
      assert.equal(byField.vat.desc, 'НДС: 22 % → Без НДС')
      assert.equal(byField.notes.desc, 'Примечание: заметка → —')
      assert.equal(byField.department.desc, 'Отдел: Основное строительство → Гарантийный отдел')
      assert.equal(events(journalOf(S.cpImport)[1].row_id).length, 1, 'у «без изменений» новых событий нет')
      S.cpUpd = { importId: r.import_id, id, before: e0 }
      // Удалённый контрагент по коду — ошибка строки.
      const dead = seed.counterparty({ name: 'ООО Тест Удалённый', deleted: true })
      const e = applyErr(P.admin, 'counterparties', [{ op: 'update', id: dead, values: { name: 'Х' }, expect: expectOf('counterparties', dead) }])
      assert.deepEqual(pickErr(e), ['22023', 'ref_exchange_row: 1: контрагент удалён (находится в «Удалённых»)'])
    })

    it('expect и «всё или ничего» для контрагентов: перечисление (в том числе NULL), «без НДС», число; ошибка в последней строке — ничего не записано', () => {
      const mk = (name) => seed.counterparty({ name })
      const w = world()
      // Перечисление статуса: в базе NULL — expect с null совпадает, с 'active' — нет.
      const nul = mk('ООО Гонка NULL-статус')
      internal(`update public.counterparties set status = null where id = ${lit(nul)}`)
      assert.equal(expectOf('counterparties', nul).status, null)
      assert.equal(apply(P.admin, 'counterparties', [upd('counterparties', nul, { name: 'ООО Гонка NULL-статус (новое)' })]).updated, 1)
      const wrong = applyErr(P.admin, 'counterparties', [{ ...upd('counterparties', nul, { name: 'ООО X' }), expect: { ...expectOf('counterparties', nul), status: 'active' } }])
      assert.deepEqual(pickErr(wrong), ['40001', `ref_exchange_stale: ${nul}: запись изменена после проверки`])
      // Правили после предпросмотра: статус (перечисление), «без НДС» (boolean), ставка (numeric(5,2)).
      for (const [field, sqlSet] of [['status', `status = 'limited'`], ['vat_exempt', 'vat_exempt = true'], ['vat_rate', 'vat_rate = 5']]) {
        const a = mk(`ООО Гонка ${field}`)
        const b = mk(`ООО Гонка ${field} вторая`)
        const rows = [ins(cpValues({ name: 'ООО Не должна записаться', inn: null, kpp: null })), upd('counterparties', a, { name: `ООО Гонка ${field} (новое)` }), upd('counterparties', b, { notes: 'после' })]
        internal(`update public.counterparties set ${sqlSet} where id = ${lit(b)}`)
        const e = applyErr(P.admin, 'counterparties', rows)
        assert.deepEqual(pickErr(e), ['40001', `ref_exchange_stale: ${b}: запись изменена после проверки`], field)
        assert.equal(expectOf('counterparties', a).name, `ООО Гонка ${field}`, 'первые строки откатились')
      }
      // Числовой expect сравнивается по значению: 22 и 22.00.
      const v = seed.counterparty({ name: 'ООО Гонка ставка' })
      internal(`update public.counterparties set vat_rate = 22 where id = ${lit(v)}`)
      assert.equal(apply(P.admin, 'counterparties', [{ ...upd('counterparties', v, { notes: 'ставка' }), expect: { ...expectOf('counterparties', v), vat_rate: 22.0 } }]).updated, 1)
      // Всё или ничего: ошибка в последней строке.
      const c = mk('ООО Всё или ничего')
      const w2 = world()
      const evBefore = events(c).length
      const e = applyErr(P.admin, 'counterparties', [ins(cpValues({ name: 'ООО Новая 1', inn: null, kpp: null })), upd('counterparties', c, { name: 'ООО Всё или ничего (новое)', status: 'limited' }),
        ins(cpValues({ name: 'ООО Новая 2', inn: null, kpp: null, vat_rate: 10, vat_exempt: true }))])
      assert.deepEqual(pickErr(e), ['22023', 'ref_exchange_row: 3: НДС: нельзя указать и ставку, и «Без НДС»'])
      assert.equal(world(), w2)
      assert.equal(events(c).length, evBefore, 'событий истории нет')
      assert.deepEqual([expectOf('counterparties', c).name, expectOf('counterparties', c).status], ['ООО Всё или ничего', 'active'])
      assert.ok(w !== w2)
    })

    it('чёрный список через загрузку закрывает учётки подрядчика и дублей по ИНН; отмена статус возвращает, учётки остаются заблокированными', () => {
      const cp = seed.counterparty({ name: 'ООО Тест ЧС', inn: '7700001555' })
      const dup = seed.counterparty({ name: 'ООО Тест ЧС (дубль)', inn: '7700001555' })
      const u1 = seed.user({ role: 'contractor', counterparty: cp, selfRegistered: true })
      const u2 = seed.user({ role: 'contractor', counterparty: dup, selfRegistered: true })
      const blocked = (u) => internal(`select is_blocked::text || '|' || is_approved::text || '|' || coalesce(blocked_by_name, '') from public.user_roles where user_id = ${lit(u)}`)
      const r = apply(P.admin, 'counterparties', [upd('counterparties', cp, { status: 'blacklist' })])
      assert.equal(r.updated, 1)
      for (const u of [u1, u2]) assert.equal(blocked(u), 'true|false|Контрагент в чёрном списке')
      assert.deepEqual(events(cp).map((x) => x.type), ['status_changed'])
      const res = revert(P.admin, r.import_id)
      assert.deepEqual(res, { ok: true, removed: 0, restored: 1, already_gone: 0 })
      assert.equal(expectOf('counterparties', cp).status, 'active')
      for (const u of [u1, u2]) assert.equal(blocked(u), 'true|false|Контрагент в чёрном списке', 'отмена загрузки учётки не открывает')
      const ev = events(cp)
      assert.deepEqual(ev.map((x) => x.type), ['status_changed', 'status_changed'])
      assert.equal(ev[1].desc, 'Статус: Чёрный список → Действующий (отмена загрузки)')
      // Новый контрагент сразу в ЧС: учётки дублей не блокируются (триггер срабатывает только при смене статуса у существующего).
      const dupUser = seed.user({ role: 'contractor', counterparty: dup, selfRegistered: true })
      const added = apply(P.admin, 'counterparties', [ins(cpValues({ name: 'ООО Тест ЧС новый', inn: '7700001555', status: 'blacklist', kpp: null }))])
      assert.equal(added.added, 1)
      assert.equal(blocked(dupUser), 'false|true|', 'учётка дубля с тем же ИНН у нового контрагента не заблокирована')
      assert.equal(revert(P.admin, added.import_id).removed, 1)
    })

    it('отмена: изменённый возвращается с событиями «отмена загрузки», добавленные удаляются вместе с историей', () => {
      const { importId, id, before } = S.cpUpd
      assert.deepEqual(revert(P.admin, importId), { ok: true, removed: 0, restored: 1, already_gone: 0 })
      assert.deepEqual(expectOf('counterparties', id), before)
      const back = events(id).filter((x) => /отмена загрузки/.test(x.desc))
      assert.deepEqual(back.map((x) => `${x.type}:${x.field}`).sort(), ['field_updated:department', 'field_updated:inn', 'field_updated:name', 'field_updated:notes', 'field_updated:vat', 'field_updated:work_type', 'status_changed:status'].sort())
      assert.equal(back.find((x) => x.field === 'vat').desc, 'НДС: Без НДС → 22 % (отмена загрузки)')
      // Отмена добавления: контрагенты и их история удалены (своя история — не конфликт).
      const ids = journalOf(S.cpImport).map((x) => x.row_id)
      assert.ok(events(ids[0]).length > 1)
      assert.deepEqual(revert(P.admin, S.cpImport), { ok: true, removed: 3, restored: 0, already_gone: 0 })
      for (const x of ids) {
        assert.equal(count('public.counterparties', `id = ${lit(x)}`), 0)
        assert.equal(count('public.counterparty_audit_log', `counterparty_id = ${lit(x)}`), 0)
      }
    })

    it('отказ отмены: изменили после загрузки, перенесли в «Удалённые», есть расценка КП, контактное лицо, файл; связь организации СУ-10 — перечнем, не ошибкой 23503', () => {
      const r = apply(P.admin, 'counterparties', [ins(cpValues({ name: 'ООО Тест А', inn: null, kpp: null })), ins(cpValues({ name: 'ООО Тест Б', inn: null, kpp: null })),
        ins(cpValues({ name: 'ООО Тест В', inn: null, kpp: null })), ins(cpValues({ name: 'ООО Тест Г', inn: null, kpp: null })), ins(cpValues({ name: 'ООО Тест Д', inn: null, kpp: null })),
        ins(cpValues({ name: 'ООО Тест Е (чистый)', inn: null, kpp: null }))])
      const [a, b, c, d, e] = journalOf(r.import_id).map((x) => x.row_id)
      internal(`update public.counterparties set notes = 'правили после' where id = ${lit(a)};
        update public.counterparties set deleted_at = now() where id = ${lit(b)};
        insert into public.kp_manual_rates (item_type, item_name, price, counterparty_id, rate_date) values ('work', 'Расценка загруженного', 5, ${lit(c)}, '2026-10-05');
        insert into public.counterparty_contacts (counterparty_id, full_name) values (${lit(d)}, 'Тест Контактов');
        insert into osp_auth.org_links (issuer, su10_org_id, counterparty_id) values ('https://auth.example.invalid', ${lit(newId('org'))}, ${lit(e)})`)
      const w = world()
      const res = revert(P.admin, r.import_id)
      assert.equal(res.ok, false)
      const byId = Object.fromEntries(res.conflicts.map((x) => [x.row_id, x.reason]))
      assert.match(byId[a], /запись изменена после загрузки/)
      assert.match(byId[b], /контрагент перенесён в «Удалённые» после загрузки/)
      assert.equal(byId[c], 'используется: kp_manual_rates 1')
      assert.equal(byId[d], 'используется: counterparty_contacts 1')
      // Связь организации СУ-10 функция видеть не может (закрытая схема): ловит страховка по имени ограничения; перечнем, не 23503.
      assert.equal(e in byId, false, 'проверке связь невидима')
      assert.equal(world(), w)
      internal(`update public.counterparties set notes = null where id = ${lit(a)}; update public.counterparties set deleted_at = null where id = ${lit(b)};
        delete from public.kp_manual_rates where counterparty_id = ${lit(c)}; delete from public.counterparty_contacts where counterparty_id = ${lit(d)}`)
      const res2 = revert(P.admin, r.import_id)
      assert.deepEqual(res2, { ok: false, total: 1, conflicts: [{ row_id: e, reason: 'контрагент связан с организацией СУ-10: снимите связь во вкладке «Организации СУ-10» и повторите отмену' }] })
      assert.equal(count('public.counterparties', `id = ${lit(a)}`), 1, 'блок отменён целиком: прочие контрагенты на месте')
      assert.equal(importOf(r.import_id).status, 'applied')
      internal(`delete from osp_auth.org_links where counterparty_id = ${lit(e)}`)
      assert.deepEqual(revert(P.admin, r.import_id), { ok: true, removed: 6, restored: 0, already_gone: 0 })
    })
  })

  // ── Объекты ─────────────────────────────────────────────────────────────────────────────────────
  describe('объекты (objects)', () => {
    it('добавление: статус по умолчанию, даты, точность чисел и границы координат; ошибки строк — без записи', () => {
      const r = apply(P.admin, 'objects', [
        ins(objValues({ name: ' Тест: ЖК Полный ', description: 'описание', developer: 'ООО Тест Застройщик', design: 'ООО Тест Проект', planned_start_date: '2027-01-15', planned_end_date: '2028-06-30',
          budget: 1250000000.5, total_area: 45678.25, email: 'obj@example.invalid', map_link: 'https://maps.example/o1', latitude: 55.75583333, longitude: 37.61777778, status: 'warranty_service' })),
        ins(objValues({ name: 'Тест: ЖК Минимум' })),
      ])
      assert.equal(r.added, 2)
      const j = journalOf(r.import_id)
      assert.deepEqual(Object.keys(j[0].after).sort(), [...TRACKED.objects].sort())
      assert.deepEqual([j[0].after.name, j[0].after.status, j[0].after.planned_start_date, j[0].after.budget, j[0].after.total_area, j[0].after.latitude, j[0].after.longitude],
        ['Тест: ЖК Полный', 'warranty_service', '2027-01-15', 1250000000.5, 45678.25, 55.75583333, 37.61777778])
      assert.deepEqual([j[1].after.status, j[1].after.budget, j[1].after.planned_end_date], ['main_construction', null, null])
      S.objImport = r.import_id
      const cases = [
        [{ name: '' }, /«Название»: не заполнено/],
        [{ name: 'я'.repeat(256) }, /«Название»: длиннее 255 знаков/],
        [{ address: '  ' }, /«Адрес»: не заполнено/],
        [{ address: null }, /«Адрес»: не заполнено/],
        [{ status: 'closed' }, /«Статус»: недопустимое значение/],
        [{ developer: 'я'.repeat(256) }, /«Застройщик»: длиннее 255 знаков/],
        [{ email: 'я'.repeat(256) }, /«Email объекта»: длиннее 255 знаков/],
        [{ planned_start_date: '15.01.2027' }, /«Начало работ \(план\)»: дата — ГГГГ-ММ-ДД/],
        [{ planned_end_date: '2027-13-01' }, /«Окончание работ \(план\)»: дата — ГГГГ-ММ-ДД/],
        [{ budget: 1.234 }, /«Бюджет, ₽»: не больше 2 знаков после запятой/],
        [{ budget: 10000000000000 }, /«Бюджет, ₽»: слишком большое число/],
        [{ budget: -1 }, /«Бюджет, ₽»: число вне допустимых пределов/],
        [{ total_area: 10000000000 }, /«Общая площадь»: слишком большое число/],
        [{ latitude: 91 }, /«Широта»: число вне допустимых пределов/],
        [{ latitude: 55.123456789 }, /«Широта»: не больше 8 знаков после запятой/],
        [{ longitude: 181 }, /«Долгота»: число вне допустимых пределов/],
        [{ longitude: 100000 }, /«Долгота»: слишком большое число/],
        [{ contract_code: 'ШИФР' }, /неизвестное поле «contract_code»/],
      ]
      const w = world()
      // Плановые даты из будущего — не ошибка (только у «Даты расценки»).
      assert.equal(apply(P.admin, 'objects', [ins(objValues({ name: 'Тест: ЖК будущего', planned_end_date: shiftDays(4000) }))]).added, 1)
      for (const [over, re] of cases) {
        const e = applyErr(P.admin, 'objects', [ins(objValues({ name: 'Тест: допустимый' })), ins(objValues(over))])
        assert.equal(e.code, '22023', JSON.stringify(over).slice(0, 60))
        assert.match(e.message, new RegExp(`^ref_exchange_row: 2: ${re.source}`), JSON.stringify(over).slice(0, 60))
      }
      assert.equal(Number(world().split('|')[6]), Number(w.split('|')[6]) + 1, 'ошибочные файлы не записаны')
    })

    it('обновление: смена статуса переписывает отдел у тендеров объекта, названия строк СУ-10 пересчитываются; отмена возвращает статус, отделы переписываются снова', () => {
      const ob = seed.object({ name: 'Тест: ЖК Статус', status: 'main_construction' })
      const td1 = seed.tender({ objectId: ob, department: 'construction' })
      const td2 = seed.tender({ objectId: ob, department: 'other' })
      const sup = apply(P.admin, 'supply_rates', [ins(supplyValues({ item_name: 'Позиция статуса', object_id: ob }))])
      const supId = journalOf(sup.import_id)[0].row_id
      const dep = (t) => internal(`select department from public.tenders where id = ${lit(t)}`)
      const r = apply(P.admin, 'objects', [upd('objects', ob, { status: 'warranty_service', name: 'Тест: ЖК Статус (новое)', budget: 5 })])
      assert.equal(r.updated, 1)
      assert.deepEqual([dep(td1), dep(td2)], ['warranty', 'other'])
      assert.equal(rowOf('supply_rates', supId).object_name, 'Тест: ЖК Статус (новое)')
      assert.deepEqual(journalOf(r.import_id)[0].after, { ...expectOf('objects', ob) })
      assert.deepEqual(revert(P.admin, r.import_id), { ok: true, removed: 0, restored: 1, already_gone: 0 })
      assert.equal(internal(`select status from public.objects where id = ${lit(ob)}`), 'main_construction')
      assert.equal(dep(td1), 'construction', 'после отмены отделы переписаны снова')
      assert.equal(rowOf('supply_rates', supId).object_name, 'Тест: ЖК Статус')
      assert.equal(revert(P.admin, sup.import_id).removed, 1)
    })

    it('expect и «всё или ничего» для объектов: перечисление (в том числе NULL), numeric(10,8), дата; ошибка в последней строке — ничего не записано', () => {
      const ob = seed.object({ name: 'Тест: ЖК гонка' })
      internal(`update public.objects set status = null, latitude = 55.755833, longitude = 37.617778 where id = ${lit(ob)}`)
      const e0 = expectOf('objects', ob)
      assert.deepEqual([e0.status, e0.latitude], [null, 55.755833], 'в базе NULL-статус и числа со сдвигом знаков (55.75583300)')
      // NULL совпадает с null, числа — по значению (55.755833 и 55.75583300).
      assert.equal(apply(P.admin, 'objects', [upd('objects', ob, { name: 'Тест: ЖК гонка (новое)' })]).updated, 1)
      const wrong = applyErr(P.admin, 'objects', [{ ...upd('objects', ob, { name: 'Тест: ЖК X' }), expect: { ...expectOf('objects', ob), status: 'main_construction' } }])
      assert.deepEqual(pickErr(wrong), ['40001', `ref_exchange_stale: ${ob}: запись изменена после проверки`])
      // Правили после предпросмотра: широта (numeric(10,8)), плановая дата, статус (перечисление).
      for (const [field, sqlSet] of [['latitude', 'latitude = 55.75583334'], ['planned_start_date', `planned_start_date = '2027-03-01'`], ['status', `status = 'warranty_service'`]]) {
        const a = seed.object({ name: `Тест: ЖК гонка ${field} А` })
        const b = seed.object({ name: `Тест: ЖК гонка ${field} Б` })
        const rows = [ins(objValues({ name: 'Тест: ЖК не должен записаться' })), upd('objects', a, { description: 'новое' }), upd('objects', b, { description: 'после' })]
        internal(`update public.objects set ${sqlSet} where id = ${lit(b)}`)
        const w = world()
        const e = applyErr(P.admin, 'objects', rows)
        assert.deepEqual(pickErr(e), ['40001', `ref_exchange_stale: ${b}: запись изменена после проверки`], field)
        assert.equal(world(), w)
        assert.equal(expectOf('objects', a).description, null, 'первая строка откатилась')
      }
      // Всё или ничего: ошибка в последней строке.
      const c = seed.object({ name: 'Тест: ЖК всё или ничего' })
      const w2 = world()
      const e = applyErr(P.admin, 'objects', [ins(objValues({ name: 'Тест: ЖК новый 1' })), upd('objects', c, { name: 'Тест: ЖК всё или ничего (новое)', status: 'warranty_service', budget: 5 }),
        ins(objValues({ name: 'Тест: ЖК новый 2', latitude: 91 }))])
      assert.deepEqual(pickErr(e), ['22023', 'ref_exchange_row: 3: «Широта»: число вне допустимых пределов'])
      assert.equal(world(), w2)
      assert.deepEqual([expectOf('objects', c).name, expectOf('objects', c).status, expectOf('objects', c).budget], ['Тест: ЖК всё или ничего', 'main_construction', null])
    })

    it('отказ отмены: на объект ссылаются тендер, ГПР (каскад), расценка СУ-10 и КП, файл объекта, охват сотрудника (массив), узел Signal, прежний одиночный объект сотрудника', () => {
      const r = apply(P.admin, 'objects', Array.from({ length: 8 }, (_, i) => ins(objValues({ name: `Тест: ЖК ссылки ${i + 1}` }))))
      const ids = journalOf(r.import_id).map((x) => x.row_id)
      const [tdr, gpr, sup, kp, fil, scope, sig, single] = ids
      const tid = seed.tender({ objectId: tdr })
      internal(`insert into public.gpr_revisions (object_id, revision_no, format, fingerprint, source_fingerprint, row_count)
          values (${lit(gpr)}, 1, 'md', repeat('a', 64), repeat('b', 64), 1);
        insert into public.kp_manual_rates (item_type, item_name, price, counterparty_id, object_id, rate_date) values ('work', 'Расценка на объекте', 5, ${lit(C.main)}, ${lit(kp)}, '2026-10-05');
        insert into osp_private.signal_nodes (node_id, object_id) values (${lit(newId('nd'))}, ${lit(sig)})`)
      const sres = apply(P.admin, 'supply_rates', [ins(supplyValues({ item_name: 'Позиция на загруженном объекте', object_id: sup }))])
      seed.file('object', fil, 'general', 'файл объекта.pdf')
      seed.user({ role: 'rx_scope', perms: { objects: 'edit' }, objectIds: [O.main, scope] })
      internal(`insert into public.user_roles (user_id, role, is_approved, object_id) values (${lit(newId('usr'))}, 'rx_scope', true, ${lit(single)})`)
      const res = revert(P.admin, r.import_id)
      assert.equal(res.ok, false)
      const byId = Object.fromEntries(res.conflicts.map((c) => [c.row_id, c.reason]))
      assert.equal(byId[tdr], 'используется: tenders 1')
      assert.match(byId[gpr], /^используется: (gpr_[a-z_]+ \d+; ?)*gpr_revisions 1$/)
      assert.equal(byId[sup], 'используется: supply_registry_rates 1')
      assert.equal(byId[kp], 'используется: kp_manual_rates 1')
      assert.equal(byId[fil], 'используется: s3_documents 1')
      assert.equal(byId[scope], 'используется: user_roles 1')
      assert.equal(byId[sig], 'используется: signal_nodes 1')
      assert.equal(byId[single], 'используется: user_roles 1')
      assert.equal(Object.keys(byId).length, 8)
      assert.equal(count('public.objects', `id = any (array[${ids.map(lit).join(',')}]::uuid[])`), 8, 'ни один объект не удалён')
      assert.equal(count('public.tenders', `id = ${lit(tid)} and object_id = ${lit(tdr)}`), 1, 'тендер остался привязан (FK SET NULL не сработал)')
      assert.equal(count('public.gpr_revisions', `object_id = ${lit(gpr)}`), 1, 'ГПР не снесён каскадом')
      assert.equal(importOf(r.import_id).status, 'applied')
      // Чистка и отмена: убираем ссылки.
      internal(`delete from public.tenders where id = ${lit(tid)}; delete from public.gpr_revisions where object_id = ${lit(gpr)};
        delete from public.kp_manual_rates where object_id = ${lit(kp)}; delete from osp_private.signal_nodes where object_id = ${lit(sig)};
        delete from public.s3_documents where owner_type = 'object' and owner_id = ${lit(fil)}; delete from public.user_roles where object_id = ${lit(single)} or ${lit(scope)}::uuid = any (object_ids)`)
      assert.equal(revert(P.admin, sres.import_id).removed, 1)
      assert.deepEqual(revert(P.admin, r.import_id), { ok: true, removed: 8, restored: 0, already_gone: 0 })
    })

    it('ссылка без ключа (файл объекта, охват сотрудника) появилась между проверкой и удалением — отмена отказывает перечнем, ничего не удалено', () => {
      seed.role('rx_late', { objects: 'edit' })
      const r = apply(P.admin, 'objects', [ins(objValues({ name: 'Тест: ЖК поздний файл' })), ins(objValues({ name: 'Тест: ЖК поздний охват' })), ins(objValues({ name: 'Тест: ЖК без поздней ссылки' }))])
      const [fileObj, scopeObj, clean] = journalOf(r.import_id).map((x) => x.row_id)
      // Проверка отмены к этому моменту прошла; «чужой» сеанс успевает добавить ссылки в момент удаления: вставка — прямо из триггера удаления
      // (в этой же транзакции, до повторного поиска). Триггер — только на время теста.
      internal(`create function public.rx_test_late_ref() returns trigger language plpgsql as $f$
        begin
          if old.name = 'Тест: ЖК поздний файл' then
            insert into public.s3_documents (owner_type, owner_id, s3_key, file_name, doc_category) values ('object', old.id, 'test/late-' || old.id, 'поздний.pdf', 'general');
          elsif old.name = 'Тест: ЖК поздний охват' then
            insert into public.user_roles (user_id, role, is_approved, object_ids) values (gen_random_uuid(), 'rx_late', true, array[old.id]);
          end if;
          return old;
        end $f$;
        create trigger rx_test_late_ref before delete on public.objects for each row execute function public.rx_test_late_ref()`)
      try {
        const w = world()
        const res = revert(P.admin, r.import_id)
        assert.equal(res.ok, false)
        assert.equal(res.total, 2)
        const byId = Object.fromEntries(res.conflicts.map((c) => [c.row_id, c.reason]))
        assert.deepEqual(Object.keys(byId).sort(), [fileObj, scopeObj].sort(), 'чистый объект в перечень не попал')
        assert.equal(byId[fileObj], 'используется: s3_documents 1 (появилось во время отмены)')
        assert.equal(byId[scopeObj], 'используется: user_roles 1 (появилось во время отмены)')
        assert.equal(world(), w, 'ничего не удалено (блок откатился вместе с поздними вставками)')
        assert.equal(count('public.objects', `id = any (array[${[fileObj, scopeObj, clean].map(lit).join(',')}]::uuid[])`), 3)
        assert.equal(count('public.s3_documents', `owner_type = 'object' and owner_id = ${lit(fileObj)}`), 0, 'поздняя вставка откатилась')
        assert.equal(count('public.user_roles', `role = 'rx_late'`), 0, 'поздняя вставка охвата откатилась')
        assert.equal(importOf(r.import_id).status, 'applied')
      } finally {
        internal(`drop trigger rx_test_late_ref on public.objects; drop function public.rx_test_late_ref()`)
      }
      // Без поздних ссылок (триггера нет) та же отмена проходит.
      assert.deepEqual(revert(P.admin, r.import_id), { ok: true, removed: 3, restored: 0, already_gone: 0 })
    })

    it('список конфликтов длиннее 1000 обрезан итоговой строкой; когда все записи уже удалены — «уже удалена», не конфликт', () => {
      const r = apply(P.admin, 'kp_rates', Array.from({ length: 1005 }, (_, i) => ins(kpValues({ item_name: `Массовая позиция ${i + 1}`, price: 10 }))), { name: 'массовая.xlsx' })
      internal(`update public.kp_manual_rates set price = 11 where item_name like 'Массовая позиция %'`)
      const res = revert(P.admin, r.import_id)
      assert.equal(res.ok, false)
      assert.equal(res.conflicts.length, 1001)
      assert.equal(res.total, 1005, 'total — полное число записей с конфликтами, перечень обрезан')
      assert.ok(res.conflicts.slice(0, 1000).every((c) => c.reason === 'запись изменена после загрузки'))
      assert.match(res.conflicts[1000].reason, /^и ещё 5 записей с конфликтами/)
      assert.ok(/^[0-9a-f-]{36}$/.test(res.conflicts[1000].row_id))
      internal(`delete from public.kp_manual_rates where item_name like 'Массовая позиция %'`)
      assert.deepEqual(revert(P.admin, r.import_id), { ok: true, removed: 0, restored: 0, already_gone: 1005 })
    })
  })

  // ── Код записи и ключ операции ──────────────────────────────────────────────────────────────────
  describe('код записи и ключ операции', () => {
    it('код записи приводится к каноническому виду: в скобках, без дефисов, заглавными — та же запись; повтор в другой записи кода — ошибка', () => {
      const id = rowKp({ name: 'Канонический код' })
      const braces = `{${id.toUpperCase()}}`
      const plain = id.replace(/-/g, '')
      const w = world()
      for (const variant of [braces, plain, id.toUpperCase()]) {
        const e = applyErr(P.admin, 'kp_rates', [upd('kp_rates', id, { price: 1 }), ins(kpValues({ item_name: 'Между' })), { ...upd('kp_rates', id, { price: 2 }), id: variant }])
        assert.deepEqual(pickErr(e), ['22023', 'ref_exchange_row: 3: код записи повторяется в файле'], variant)
      }
      assert.equal(world(), w)
      // Один вызов с кодом в любой записи — запись найдена, в журнале — канонический код; stale называет канонический код.
      const r = apply(P.admin, 'kp_rates', [{ ...upd('kp_rates', id, { price: 7 }), id: braces }])
      assert.equal(r.updated, 1)
      assert.equal(journalOf(r.import_id)[0].row_id, id)
      internal(`update public.kp_manual_rates set note = 'после проверки' where id = ${lit(id)}`)
      const stale = applyErr(P.admin, 'kp_rates', [{ ...upd('kp_rates', id, { price: 8 }), expect: { ...expectOf('kp_rates', id), note: null }, id: plain }])
      assert.deepEqual(pickErr(stale), ['40001', `ref_exchange_stale: ${id}: запись изменена после проверки`])
      // reg_id СУ-10: заглавные буквы — тот же код; не 32 знака — «не найдена».
      const s = apply(P.admin, 'supply_rates', [ins(supplyValues({ item_name: 'Канонический reg_id' }))])
      const reg = journalOf(s.import_id)[0].row_id
      const e2 = applyErr(P.admin, 'supply_rates', [upd('supply_rates', reg, { price: 1 }), { ...upd('supply_rates', reg, { price: 2 }), id: reg.toUpperCase() }])
      assert.deepEqual(pickErr(e2), ['22023', 'ref_exchange_row: 2: код записи повторяется в файле'])
      const r2 = apply(P.admin, 'supply_rates', [{ ...upd('supply_rates', reg, { price: 3 }), id: reg.toUpperCase() }])
      assert.equal(journalOf(r2.import_id)[0].row_id, reg)
      assert.deepEqual(pickErr(applyErr(P.admin, 'supply_rates', [{ ...upd('supply_rates', reg, { price: 4 }), id: reg.slice(1) }])), ['22023', 'ref_exchange_row: 1: запись с таким кодом не найдена'])
    })

    it('operation_id: повтор вызова с уже записанным ключом возвращает прежний ответ и ничего не пишет; неверный ключ — 22023; без ключа записи независимы', () => {
      const op = newId('op')
      const rows = [ins(objValues({ name: 'Тест: ЖК ключ операции' }))]
      const r1 = apply(P.admin, 'objects', rows, { operation_id: op, unchanged: 0 })
      assert.equal(r1.added, 1)
      assert.equal(importOf(r1.import_id).operation_id, op)
      const w = world()
      // Тот же вызов (другим администратором, ключ — заглавными, строки могут быть и другими): ответ первой записи.
      const r2 = apply(P.admin2, 'objects', rows, { operation_id: op.toUpperCase() })
      assert.deepEqual(r2, r1)
      assert.deepEqual(apply(P.admin, 'objects', [], { operation_id: op }), r1)
      assert.equal(world(), w, 'ничего не записано')
      // После отмены повтор отвечает тем же (запись о загрузке есть) и не записывает объект снова.
      assert.equal(revert(P.admin, r1.import_id).removed, 1)
      const w2 = world()
      assert.deepEqual(apply(P.admin, 'objects', rows, { operation_id: op }), r1)
      assert.equal(world(), w2)
      // Права проверяются до ключа: не администратор прежнего ответа не получает.
      assert.equal(asErr(P.emp, applySql('objects', rows, { operation_id: op })).code, '42501')
      // Новый ключ и вызов без ключа — отдельные записи.
      const r3 = apply(P.admin, 'objects', [ins(objValues({ name: 'Тест: ЖК другой ключ' }))], { operation_id: newId('op') })
      const r4 = apply(P.admin, 'objects', [ins(objValues({ name: 'Тест: ЖК без ключа 1' }))])
      const r5 = apply(P.admin, 'objects', [ins(objValues({ name: 'Тест: ЖК без ключа 2' }))])
      assert.equal(new Set([r1.import_id, r3.import_id, r4.import_id, r5.import_id]).size, 4)
      assert.equal(importOf(r4.import_id).operation_id, null)
      for (const bad of ['"не-ключ"', '5', 'true', '{}']) {
        const e = asErr(P.admin, `select public.ref_exchange_apply('objects', '{"name": "x.xlsx", "rows_total": 0, "excluded": 0, "operation_id": ${bad}}', '[]')`)
        assert.deepEqual(pickErr(e), ['22023', 'ref_exchange: operation_id — uuid'], bad)
      }
      // Ключ уникален и на уровне таблицы.
      assert.equal(internal(`select count(*) from pg_indexes where indexname = 'ref_exchange_imports_operation_idx' and indexdef like '%UNIQUE%WHERE%operation_id IS NOT NULL%'`), '1')
      assert.throws(() => internal(`insert into public.ref_exchange_imports (kind, file_name, operation_id) values ('objects', 'x.xlsx', ${lit(op)})`), /duplicate key|unique/)
    })
  })

  // ── Блокировки ──────────────────────────────────────────────────────────────────────────────────
  // Запись и отмена идут до 120 с; пока транзакция открыта, строки, которые она меняет, не должны останавливать чужие вставки со ссылкой на
  // них (проверка внешнего ключа берёт FOR KEY SHARE): запись и возврат изменённых — FOR NO KEY UPDATE, а не FOR UPDATE.
  describe('блокировки: чужая вставка со ссылкой на изменяемую запись не ждёт', () => {
    // Сеанс держит транзакцию открытой (пауза после вызова), пока идёт проверка в другом соединении.
    const holding = (statement, seconds = 4) => new Promise((resolve) => {
      const child = spawn('psql', [...psqlArgs(), '-f', '-'], { env: env() })
      let err = ''
      child.stderr.on('data', (d) => { err += d })
      child.on('close', (code) => resolve({ code, err }))
      child.stdin.end(`\\set VERBOSITY verbose\nSET client_min_messages = warning;\nBEGIN;\nSET LOCAL "request.jwt.claims" = '${JSON.stringify(claims(P.admin))}';\n`
        + `${statement.trim().replace(/;?$/, ';')}\nselect pg_sleep(${seconds});\nCOMMIT;\n`)
    })
    const sleeping = async (seconds = 4) => {
      for (let i = 0; i < 150; i++) {
        if (sql(`select count(*) from pg_stat_activity where state = 'active' and query like 'select pg_sleep(${seconds})%'`) !== '0') return
        await new Promise((r) => setTimeout(r, 100))
      }
      throw new Error('сеанс не дошёл до паузы')
    }
    // Вставка расценки КП ссылается на контрагента и объект (внешние ключи) — проверка берёт FOR KEY SHARE; ждать больше 300 мс не будет.
    const insertRate = (cp, ob) => run(`SET lock_timeout = '300ms';\ninsert into public.kp_manual_rates (item_type, item_name, price, counterparty_id, object_id, rate_date)
      values ('work', 'Ссылка во время загрузки', 1, ${lit(cp)}, ${lit(ob)}, '2026-10-05')`)

    it('контрагенты: загрузка с обновлением открыта — вставка со ссылкой на того же контрагента проходит; контроль: FOR UPDATE её останавливает', async () => {
      const cp = seed.counterparty({ name: 'ООО Блокировки А' })
      const ob = seed.object({ name: 'Тест: ЖК блокировки А' })
      const rows = [upd('counterparties', cp, { name: 'ООО Блокировки А (новое)', status: 'limited' })]
      const hold = holding(applySql('counterparties', rows))
      await sleeping()
      const r = insertRate(cp, ob)
      assert.ok(r.ok, `вставка не должна ждать: ${r.err.split('\n').find((l) => /ERROR/.test(l)) || r.err}`)
      const done = await hold
      assert.equal(done.code, 0, done.err)
      assert.equal(expectOf('counterparties', cp).name, 'ООО Блокировки А (новое)')
      assert.equal(count('public.kp_manual_rates', `item_name = 'Ссылка во время загрузки' and counterparty_id = ${lit(cp)}`), 1)
      // Контроль: тот же сценарий с FOR UPDATE (старое поведение) — вставка упирается в lock_timeout.
      const hold2 = holding(`select 1 from public.counterparties where id = ${lit(cp)} for update`)
      await sleeping()
      const blocked = insertRate(cp, ob)
      assert.equal(errOf(blocked).code, '55P03', 'FOR UPDATE останавливает проверку внешнего ключа')
      assert.equal((await hold2).code, 0)
    })

    it('объекты: загрузка с обновлением открыта — вставка со ссылкой на тот же объект проходит', async () => {
      const cp = seed.counterparty({ name: 'ООО Блокировки Б' })
      const ob = seed.object({ name: 'Тест: ЖК блокировки Б' })
      const hold = holding(applySql('objects', [upd('objects', ob, { name: 'Тест: ЖК блокировки Б (новое)', status: 'warranty_service', budget: 7 })]))
      await sleeping()
      const r = insertRate(cp, ob)
      assert.ok(r.ok, `вставка не должна ждать: ${r.err.split('\n').find((l) => /ERROR/.test(l)) || r.err}`)
      assert.equal((await hold).code, 0)
      assert.equal(expectOf('objects', ob).name, 'Тест: ЖК блокировки Б (новое)')
    })

    it('отмена: изменённые записи возвращаются с FOR NO KEY UPDATE — вставка со ссылкой на них проходит; добавленные (будут удалены) блокируются FOR UPDATE', async () => {
      const cp = seed.counterparty({ name: 'ООО Блокировки В' })
      const ob = seed.object({ name: 'Тест: ЖК блокировки В' })
      const cpAdd = apply(P.admin, 'counterparties', [ins(cpValues({ name: 'ООО Блокировки В добавленный', inn: null, kpp: null }))])
      const upd1 = apply(P.admin, 'counterparties', [upd('counterparties', cp, { name: 'ООО Блокировки В (новое)' })])
      const hold = holding(`select public.ref_exchange_revert(${lit(upd1.import_id)})`)
      await sleeping()
      const r = insertRate(cp, ob)
      assert.ok(r.ok, `вставка не должна ждать: ${r.err.split('\n').find((l) => /ERROR/.test(l)) || r.err}`)
      assert.equal((await hold).code, 0)
      assert.equal(expectOf('counterparties', cp).name, 'ООО Блокировки В')
      // Добавленный контрагент перед удалением блокируется целиком: ссылающаяся вставка ждёт и уходит в lock_timeout.
      const addedId = journalOf(cpAdd.import_id)[0].row_id
      const hold2 = holding(`select public.ref_exchange_revert(${lit(cpAdd.import_id)})`)
      await sleeping()
      assert.equal(errOf(insertRate(addedId, ob)).code, '55P03')
      assert.equal((await hold2).code, 0)
      assert.equal(count('public.counterparties', `id = ${lit(addedId)}`), 0)
    })
  })

  // ── Замена pre_request ──────────────────────────────────────────────────────────────────────────
  describe('замена pre_request: тело сверяется перед заменой', () => {
    const migrationText = () => read(MIGRATION)
    const hasBackup = () => sql(`select count(*) from osp_private.policy_backup_20270316 where table_name = 'osp_private.pre_request()'`)

    it('тело изменено вручную — миграция отказывает, функция и копия не меняются', () => {
      const changed = `CREATE OR REPLACE FUNCTION osp_private.pre_request() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM set_config('statement_timeout', '5s', true); END $$;`
      const r = run(`BEGIN;\n${changed}\n${migrationText()}\nROLLBACK;`)
      const e = errOf(r)
      assert.equal(e.code, 'P0001')
      assert.match(e.message, /osp_private\.pre_request\(\): тело отличается от того, что ставит загрузка базы/)
      // Такую замену миграция не затрагивает ни в одной транзакции: тело базы по-прежнему новое.
      assert.equal(sql(`select pg_get_functiondef('osp_private.pre_request()'::regprocedure) like '%rx_timeout%'`), 't')
    })

    it('прежнее тело с другими пробелами и переводами строк принимается и копируется; новое тело (повтор) принимается, копию не трогает', () => {
      const reformatted = preBefore.replace(/\n/g, '\n\n  ').replace(/ \(/g, '  (')
      const out = must(`BEGIN;
        DELETE FROM osp_private.policy_backup_20270316 WHERE table_name = 'osp_private.pre_request()';
        ${reformatted};
        ${migrationText()}
        select 'копия: ' || count(*) || ' ' || bool_and(qual not like '%rx_timeout%' and qual like '%CASE v_role WHEN%')::text from osp_private.policy_backup_20270316 where table_name = 'osp_private.pre_request()';
        select 'тело новое: ' || (pg_get_functiondef('osp_private.pre_request()'::regprocedure) like '%rx_timeout%')::text;
        ROLLBACK;`)
      assert.ok(out.includes('тело новое: true'))
      // Копия сохранена с прежним телом (на момент копирования — оно прежнее, а не новое).
      assert.ok(out.includes('копия: 1 true'), out.join('\n'))
      // Повтор на новом теле без копии (копию кто-то удалил): миграция проходит, подставной копии не создаёт.
      const again = must(`BEGIN;
        DELETE FROM osp_private.policy_backup_20270316 WHERE table_name = 'osp_private.pre_request()';
        ${migrationText()}
        select 'копий: ' || count(*) from osp_private.policy_backup_20270316 where table_name = 'osp_private.pre_request()';
        ROLLBACK;`)
      assert.ok(again.includes('копий: 0'), again.join('\n'))
      assert.equal(hasBackup(), '1', 'в базе копия на месте (транзакции отменены)')
    })
  })

  // ── Файл книги ──────────────────────────────────────────────────────────────────────────────────
  describe('файл книги: привязка и чтение', () => {
    it('привязка: общий файл категории ref_exchange владельца-загрузки; чужая категория, чужой владелец, второй файл — отказ; администратор видит строку файла, остальные — нет', () => {
      const r = apply(P.admin, 'objects', [ins(objValues({ name: 'Тест: ЖК файл книги' }))])
      const imp = r.import_id
      const attach = (uid, doc, i = imp) => asErr(uid, `select public.ref_exchange_attach_file(${lit(i)}, ${lit(doc)})`)
      const good = seed.file('general', imp, 'ref_exchange', 'справочник.xlsx')
      const wrongCat = seed.file('general', imp, 'general')
      const wrongCat2 = seed.file('general', imp, 'kp_manual_rate')
      const wrongOwner = seed.file('general', newId('imp'), 'ref_exchange')
      const wrongType = seed.file('object', imp, 'ref_exchange')
      for (const doc of [wrongCat, wrongCat2, wrongOwner, wrongType, newId('doc')]) {
        assert.deepEqual(pickErr(attach(P.admin, doc)), ['22023', 'ref_exchange: файл не относится к этой загрузке'], doc)
      }
      assert.deepEqual(pickErr(asErr(P.admin, `select public.ref_exchange_attach_file(${lit(newId('imp'))}, ${lit(good)})`)), ['P0002', 'ref_exchange: загрузка не найдена'])
      for (const uid of [P.emp, P.contractor, P.noRights, P.unknown]) assert.equal(attach(uid, good).code, '42501', uid)
      assert.equal(importOf(imp).s3_document_id, null)
      as(P.admin2, `select public.ref_exchange_attach_file(${lit(imp)}, ${lit(good)})`)
      assert.equal(importOf(imp).s3_document_id, good)
      // Только пустая привязка.
      const second = seed.file('general', imp, 'ref_exchange', 'второй.xlsx')
      assert.deepEqual(pickErr(attach(P.admin, second)), ['55000', 'ref_exchange: к загрузке уже привязан файл'])
      assert.deepEqual(pickErr(attach(P.admin, good)), ['55000', 'ref_exchange: к загрузке уже привязан файл'])
      S.bookFile = good
      S.bookImport = imp
      // Чтение строки файла: только администратор (и суперадминистратор), права раздела не нужны и не помогают.
      const seen = (uid, doc) => probe(uid, `select count(*) from public.s3_documents where id = ${lit(doc)}`)
      for (const uid of [P.admin, P.admin2, P.super]) assert.equal(seen(uid, good), '1', `администратор ${uid}`)
      for (const uid of [P.emp, P.noRights, P.contractor, P.blockedAdmin, P.pendingAdmin, P.unknown, null]) assert.equal(seen(uid, good), '0', `не администратор ${uid}`)
      // Изменение и удаление под токеном — тоже только администратору (правило FOR ALL).
      assert.equal(probe(P.emp, `with d as (delete from public.s3_documents where id = ${lit(good)} returning 1) select count(*) from d`), '0')
      // Удалили строку файла — журнал помнит «файл не сохранён» (ON DELETE SET NULL).
      internal(`delete from public.s3_documents where id = ${lit(second)}`)
      internal(`delete from public.s3_documents where id = ${lit(good)}`)
      assert.equal(importOf(imp).s3_document_id, null)
      assert.equal(revert(P.admin, imp).removed, 1)
    })

    it('регрессии правила s3_documents: kp_manual_rate — при «Реестре расценок»; psdc_source — при просмотре договоров; section_template и общие файлы — всем сотрудникам; охват договоров прежний', () => {
      const empRegistry = seed.user({ role: 'rx_reg', perms: { rates_registry: 'view' }, fullName: 'Реестров Р. Р.' })
      const empContracts = seed.user({ role: 'rx_ctr', perms: { contracts: 'view' }, objectIds: [O.main] })
      const empNothing = seed.user({ role: 'rx_nil', perms: { objects: 'view' } })
      const f = {
        kp: seed.file('general', newId('kpr'), 'kp_manual_rate'),
        psdc: seed.file('general', newId('psdc'), 'psdc_source'),
        tpl: seed.file('general', newId('tpl'), 'section_template'),
        any: seed.file('general', newId('any'), 'vor_request_vor'),
        book: seed.file('general', newId('imp'), 'ref_exchange'),
      }
      const ctrIn = newId('ctr')
      const ctrOut = newId('ctr')
      internal(`insert into public.contracts (id, contract_number, contract_date, object_id, record_type) values (${lit(ctrIn)}, 'РК-1', '2027-02-01', ${lit(O.main)}, 'dp'), (${lit(ctrOut)}, 'РК-2', '2027-02-01', ${lit(O.other)}, 'dp')`)
      f.ctrIn = seed.file('contract', ctrIn, 'general')
      f.ctrOut = seed.file('contract', ctrOut, 'general')
      const view = (uid) => Object.fromEntries(Object.entries(f).map(([k, id]) => [k, probe(uid, `select count(*) from public.s3_documents where id = ${lit(id)}`)]))
      // Сотрудник с «Реестром расценок»: КП и общие файлы; без «Договоров» — ПСДЦ и договоры не видит; книгу обмена не видит.
      assert.deepEqual(view(empRegistry), { kp: '1', psdc: '0', tpl: '1', any: '1', book: '0', ctrIn: '0', ctrOut: '0' })
      // Сотрудник с «Договорами» и охватом объекта: ПСДЦ видит, КП — нет, договор вне охвата — нет.
      assert.deepEqual(view(empContracts), { kp: '0', psdc: '1', tpl: '1', any: '1', book: '0', ctrIn: '1', ctrOut: '0' })
      // Сотрудник без разделов: общие файлы видны (как раньше), КП и ПСДЦ — нет.
      assert.deepEqual(view(empNothing), { kp: '0', psdc: '0', tpl: '1', any: '1', book: '0', ctrIn: '0', ctrOut: '0' })
      // Администратор и суперадминистратор — всё, включая книгу; подрядчик, заблокированный и без токена — ничего.
      const all = { kp: '1', psdc: '1', tpl: '1', any: '1', book: '1', ctrIn: '1', ctrOut: '1' }
      assert.deepEqual(view(P.admin), all)
      assert.deepEqual(view(P.super), all)
      const none = Object.fromEntries(Object.keys(all).map((k) => [k, '0']))
      assert.deepEqual(view(P.contractor), none)
      assert.deepEqual(view(null), none)
      assert.deepEqual(view(P.blockedAdmin), none)
      // Ветка касается только общих файлов: файл той же категории у другого владельца идёт по правилу своего владельца (тендер — права разделов).
      const other = seed.file('tender', newId('tdr'), 'ref_exchange')
      assert.equal(probe(empRegistry, `select count(*) from public.s3_documents where id = ${lit(other)}`), '0', 'тендер: нужны права «Тендеров»')
      assert.equal(probe(empRegistry, `select count(*) from public.s3_documents where doc_category = 'ref_exchange' and owner_type = 'general'`), '0')
      assert.ok(Number(probe(P.admin, `select count(*) from public.s3_documents where doc_category = 'ref_exchange' and owner_type = 'general'`)) >= 1)
    })
  })

  // ── Круг «выгрузка → загрузка» на ненормализованных данных ─────────────────────────────────────
  describe('круг «выгрузка → загрузка»', () => {
    it('ненормализованные данные (двойные пробелы, пробелы по краям, нестандартный перечень видов работ) — «без изменений»: ни записи, ни событий истории', () => {
      // Строки с «грязными» значениями: триггеры нормализации выключены на время вставки (так данные лежали до их появления).
      internal(`alter table public.kp_manual_rates disable trigger kp_manual_rates_stamp`)
      const kp = newId('kpr')
      try {
        internal(`insert into public.kp_manual_rates (id, item_type, item_name, unit, price, counterparty_id, rate_date, doc_url, note)
          values (${lit(kp)}, 'material', '  Кабель   грязный  ', ' м ', 10.5, ${lit(C.main)}, '2026-10-05', null, '  с пробелами  ')`)
      } finally { internal(`alter table public.kp_manual_rates enable trigger kp_manual_rates_stamp`) }
      const sup = apply(P.admin, 'supply_rates', [ins(supplyValues({ item_name: 'Грязная позиция' }))])
      const supId = journalOf(sup.import_id)[0].row_id
      internal(`update osp_private.supply_registry_rates set item_name = '  Грязная   позиция ', unit = ' т ', contractor_label = '  ООО   Грязный  ' where reg_id = ${lit(supId)}`)
      const cp = seed.counterparty({ name: '  ООО   Тест  Грязный ', workType: 'Монолитные работы,Кровля' })
      internal(`update public.counterparties set notes = '  заметка  ', inn = null where id = ${lit(cp)}`)
      const evBefore = events(cp).length
      const w = world()
      // Файл — ровно то, что выгрузка записала из базы (без изменений в ячейках): значения строк = текущим значениям.
      const same = (kind, id, extra = {}) => { const e = expectOf(kind, id); return { op: 'update', id, values: { ...e, ...extra }, expect: e } }
      const r1 = apply(P.admin, 'kp_rates', [same('kp_rates', kp)])
      const r2 = apply(P.admin, 'supply_rates', [same('supply_rates', supId)])
      const r3 = apply(P.admin, 'counterparties', [{ ...same('counterparties', cp), values: { ...expectOf('counterparties', cp), work_type: 'Монолитные работы, Кровля' } }])
      for (const r of [r1, r2, r3]) assert.deepEqual([r.added, r.updated, r.unchanged], [0, 0, 1])
      assert.equal(events(cp).length, evBefore, 'событий истории нет')
      assert.equal(rowOf('kp_rates', kp).item_name, '  Кабель   грязный  ', 'строка не тронута (триггер нормализации не срабатывал)')
      assert.equal(rowOf('supply_rates', supId).item_name, '  Грязная   позиция ')
      assert.equal(expectOf('counterparties', cp).work_type, 'Монолитные работы,Кровля')
      assert.deepEqual(world().split('|').map(Number).map((n, i) => n - Number(w.split('|')[i])), [3, 0, 0, 0, 0, 0, 0, 0], 'только три записи журнала загрузок, строк загрузок нет')
      // Реально изменилось только одно поле — пишется и журналируется оно одно; нормализация остального — побочный эффект триггера КП.
      const r4 = apply(P.admin, 'kp_rates', [same('kp_rates', kp, { price: 11 })])
      assert.equal(r4.updated, 1)
      const j = journalOf(r4.import_id)[0]
      assert.deepEqual(Object.keys(j.after).sort(), [...TRACKED.kp_rates].sort())
      assert.equal(j.before.price, 10.5)
      assert.equal(j.after.price, 11)
      assert.equal(revert(P.admin, r4.import_id).restored, 1)
      // Тот же круг на данных с дублем ИНН и удалённым подрядчиком: ссылки не меняются — без сопоставления и без ошибки.
      const dupA = seed.counterparty({ name: 'ООО Тест Дубль ИНН', inn: '7700002002' })
      const dupB = seed.counterparty({ name: 'ООО Тест Дубль ИНН (второй)', inn: '7700002002' })
      const gone = seed.counterparty({ name: 'ООО Тест Удалён после', inn: '7700002003' })
      const k1 = seed.kpRate({ counterparty: dupB, objectId: O.main, name: 'Круг: дубль ИНН' })
      const k2 = seed.kpRate({ counterparty: gone, objectId: O.main, name: 'Круг: удалённый подрядчик', tenderId: seed.tender({ objectId: O.other }) })
      internal(`update public.counterparties set deleted_at = now() where id = ${lit(gone)}`)
      const r5 = apply(P.admin, 'kp_rates', [same('kp_rates', k1), same('kp_rates', k2)])
      assert.deepEqual([r5.updated, r5.unchanged], [0, 2], `${dupA}`)
    })
  })

  // ── Правила проверки прав под одну учётку ──────────────────────────────────────────────────────
  describe('проверка прав под одну учётку (migration/target/sql/rights-check-body.sql)', () => {
    it('правило 12: ни одна функция не упоминает закрытую схему входа — и «основная» проверка его проходит; отметка пропуска у трёх функций и только у них; правила таблиц обёрнуты', () => {
      const body = read(file('migration', 'target', 'sql', 'rights-check-body.sql'))
      const out = must(`BEGIN;\n${body}\nROLLBACK;`).filter((l) => /^(OK|FAIL) /.test(l))
      const rule12 = out.find((l) => /пароли своего входа закрыты|своего входа ещё нет/.test(l))
      assert.equal(rule12, 'OK пароли своего входа закрыты: только отметка osp:auth, функциям и представлениям портала недоступны', out.join('\n'))
      // Закрытая схема на стенде есть (иначе правило 12 пропускало бы всё): проверка настоящая.
      assert.equal(sql(`select to_regnamespace('osp_auth') is not null`), 't')
      assert.equal(sql(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname not in ('pg_catalog', 'information_schema')
        and (p.prosrc ~ 'osp_auth' or coalesce(p.proconfig::text, '') ~ 'osp:auth')`), '0')
      // Правило 5: отметка пропуска — у всех служебных функций обмена и только у них (в слепке прочие функции Supabase-вида не в счёт).
      assert.equal(sql(`select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'ref\\_exchange\\_%'
        and p.prosecdef and coalesce(p.proconfig::text, '') ~ 'application_name=osp:internal'`), '3')
      assert.equal(sql(`select count(*) from pg_proc p where p.pronamespace in ('public'::regnamespace, 'osp_private'::regnamespace)
        and (p.proname like 'ref\\_exchange\\_%' or p.proname like 'rx\\_%') and not p.prosecdef and coalesce(p.proconfig::text, '') ~ 'osp:internal'`), '0')
      // Правила 1, 2, 4: таблицы обмена — правила по строкам действуют на владельца, есть пропуск, у политики чтения обёртка.
      assert.equal(sql(`select count(*) from pg_class c where c.oid in ('public.ref_exchange_imports'::regclass, 'osp_private.ref_exchange_rows'::regclass)
        and c.relrowsecurity and c.relforcerowsecurity`), '2')
      const q = sql(`select regexp_replace(pg_get_expr(p.polqual, p.polrelid), '\\s+', ' ', 'g') from pg_policy p where p.polrelid = 'public.ref_exchange_imports'::regclass and p.polname = 'ref_exchange_imports_read'`)
      assert.match(q, /^ ?CASE WHEN \( SELECT osp_private\.bypass\(\) AS bypass\) THEN true ELSE \(\( SELECT osp_private\.role_in\(/)
      assert.equal(sql(`select roles::text from osp_meta.policy_roles where table_name = 'ref_exchange_imports' and policy_name = 'ref_exchange_imports_read'`), '{authenticated}')
      // Служебные функции работают только под пропуском: без токена они отказывают, а не читают данные в обход правил.
      assert.equal(errOf(run(`select public.ref_exchange_apply('objects', '{"name":"x","rows_total":0,"excluded":0}', '[]')`)).code, '42501')
    })
  })

  // ── Предел времени ──────────────────────────────────────────────────────────────────────────────
  describe('предел времени вызова (osp_private.pre_request из миграции)', () => {
    // Как PostgREST: claims и путь запроса — настройками транзакции, затем pre_request отдельной командой; смотрим, что она поставила.
    const limit = (claimObj, path) => must(`BEGIN;
      SET LOCAL "request.jwt.claims" = '${JSON.stringify(claimObj)}';
      ${path === undefined ? '' : `SET LOCAL "request.path" = '${path}';`}
      select osp_private.pre_request();
      select current_setting('statement_timeout') || '|' || current_setting('application_name') || '|' || current_setting('TimeZone');
      ROLLBACK;`).at(-1)
    it('вошедший: 120 с — только на путях записи и отмены обмена; на другом пути, без пути, на похожих путях — 30 с; прежняя проверка роли и идентификатора на месте', () => {
      const me = { sub: P.admin, role: 'authenticated' }
      for (const path of ['/rpc/ref_exchange_apply', '/rpc/ref_exchange_revert']) assert.equal(limit(me, path), '2min|osp-postgrest|UTC', path)
      for (const path of ['/rpc/ref_exchange_attach_file', '/rpc/tenders', '/tenders', '/rpc/ref_exchange_apply/', '/rpc/REF_EXCHANGE_APPLY', '/rpc/ref_exchange_apply2', '/', '']) {
        assert.equal(limit(me, path), '30s|osp-postgrest|UTC', `путь «${path}»`)
      }
      assert.equal(limit(me, undefined), '30s|osp-postgrest|UTC', 'путь не передан')
      // Анониму — 3 с на любом пути (в том числе записи и отмены), служебным — 120 с.
      for (const path of ['/rpc/ref_exchange_apply', '/rpc/tenders', undefined]) {
        assert.equal(limit({ role: 'anon' }, path), '3s|osp-postgrest|UTC', `anon ${path}`)
        assert.equal(limit({ role: 'service_role' }, path), '2min|osp-postgrest|UTC', `service_role ${path}`)
      }
      // Роль не из списка и вошедший без идентификатора — отказ, как раньше.
      assert.equal(errOf(run(txn('osp-api', { role: 'osp_runtime', sub: P.admin }, 'select osp_private.pre_request()'))).code, '42501')
      assert.match(errOf(run(txn('osp-api', { role: 'authenticated' }, 'select osp_private.pre_request()'))).message, /у вошедшего нет идентификатора/)
    })

    it('выбор предела — чистая функция rx_timeout; тело pre_request — прежнее плюс вызов её; прежнее тело сохранено для отката', () => {
      assert.equal(sql(`select string_agg(osp_private.rx_timeout(r, p), ' ' order by r, p) from (values ('anon', '/rpc/ref_exchange_apply'), ('authenticated', '/rpc/ref_exchange_apply'),
        ('authenticated', '/rpc/x'), ('authenticated', NULL), ('service_role', '/rpc/x')) v(r, p)`), '3s 120s 30s 30s 120s')
      const now = sql(`select pg_get_functiondef('osp_private.pre_request()'::regprocedure)`)
      const flat = (text) => text.replace(/\s+/g, ' ')
      // Прежнее тело: тот же набор команд, кроме выбора предела (прежде — CASE по роли, теперь — rx_timeout по роли и пути).
      for (const part of ["set_config('TimeZone', 'UTC', true)", "set_config('application_name', 'osp-postgrest', true)", "v_role NOT IN ('anon', 'authenticated', 'service_role')",
        "'запрос не от шлюза: в токене нет роли пользователя'", "v_role = 'authenticated' AND auth.uid() IS NULL", "'запрос не от шлюза: у вошедшего нет идентификатора'"]) {
        assert.ok(flat(preBefore).includes(part) && flat(now).includes(part), part)
      }
      assert.ok(flat(preBefore).includes("WHEN 'anon' THEN '3s' WHEN 'authenticated' THEN '30s' ELSE '120s'"))
      assert.ok(flat(now).includes("osp_private.rx_timeout(v_role, current_setting('request.path', true))"))
      assert.equal(sql(`select md5(qual) from osp_private.policy_backup_20270316 where table_name = 'osp_private.pre_request()' and policy_name = 'function'`), preMd5, 'копия — тело до миграции, повтор миграции её не перезаписал')
      // Проверка прав 9: pre_request на месте, закрытая схема «всем» недоступна.
      const rights = must(`BEGIN;\n${read(file('migration', 'target', 'sql', 'rights-check-body.sql'))}\nROLLBACK;`).filter((l) => /^(OK|FAIL) /.test(l))
      assert.ok(rights.includes('OK закрытая схема: проверка начала запроса на месте, «всем» схема недоступна'), rights.join('\n'))
    })
  })

  // ── Аварийный откат ────────────────────────────────────────────────────────────────────────────
  // Откат выполняется владельцем без прав суперпользователя (на проде — единственная учётка с FORCE RLS): без отметки служебной операции
  // копия правила и строки файлов ему не видны. Объекты передаются владельцу внутри самой транзакции, которая в конце отменяется.
  describe('аварийный откат (под учёткой владельца, в транзакции, которая отменяется)', () => {
    const state = `select (select count(*) from pg_proc p where p.pronamespace in ('public'::regnamespace, 'osp_private'::regnamespace)
        and (p.proname like 'ref\\_exchange\\_%' or p.proname like 'rx\\_%')) || '|' ||
      (select count(*) from pg_policies where tablename = 'ref_exchange_imports' and policyname = 'ref_exchange_imports_read') || '|' ||
      (select count(*) from osp_meta.policy_roles where policy_name = 'ref_exchange_imports_read') || '|' ||
      (select count(*) > 0 from public.ref_exchange_imports) || '|' || (select count(*) > 0 from osp_private.ref_exchange_rows) || '|' ||
      (select (qual ~ 'ref_exchange')::text from pg_policies where tablename = 's3_documents' and policyname = 'portal_employee_all')`
    const asOwner = `ALTER TABLE public.s3_documents OWNER TO rx_owner;
      ALTER TABLE public.ref_exchange_imports OWNER TO rx_owner;
      ALTER TABLE osp_private.ref_exchange_rows OWNER TO rx_owner;
      ALTER TABLE osp_private.policy_backup_20270316 OWNER TO rx_owner;
      ALTER FUNCTION osp_private.pre_request() OWNER TO rx_owner;
      DO $o$ DECLARE f record; BEGIN
        FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p WHERE p.pronamespace = 'osp_private'::regnamespace AND p.proname LIKE 'rx\\_%' LOOP
          EXECUTE format('ALTER FUNCTION %s OWNER TO rx_owner', f.sig);
        END LOOP;
      END $o$;
      SET LOCAL ROLE rx_owner;`
    const rollback = (withMark = true) => read(ROLLBACK).replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '')
      .replace(withMark ? /(?!)/ : /^SET LOCAL application_name = 'osp:internal';$/m, '')
    // Тело pre_request равно прежнему (загрузка инструментами переноса): сравнение по md5 определения.
    const preIsOld = () => `select 'pre_request: ' || (md5(pg_get_functiondef('osp_private.pre_request()'::regprocedure)) = '${preMd5}')::text`
    const same = `(select pg_get_expr(polqual, polrelid) from pg_policy where polrelid = 'public.s3_documents'::regclass and polname = 'portal_employee_all')
        = (select qual from osp_private.policy_backup_20270316 where table_name = 's3_documents' and policy_name = 'portal_employee_all')`

    it('откат начинается с отметки служебной операции (образец — откат 20270120)', () => {
      assert.match(read(ROLLBACK), /^BEGIN;\nSET LOCAL lock_timeout = '10s';\nSET LOCAL application_name = 'osp:internal';$/m)
    })

    it('файлы книг в базе есть — правило файлов остаётся (не открываем их всем), функции и правило журнала убраны, данные на месте', () => {
      assert.ok(count('public.s3_documents', `doc_category = 'ref_exchange' and owner_type = 'general'`) > 0, 'файлы книг от прежних сценариев')
      const out = must(`BEGIN;\n${asOwner}\n${rollback()}\n${preIsOld()};\n${state};\nROLLBACK;`)
      assert.equal(out.at(-1), '0|0|0|true|true|true')
      assert.ok(out.includes('pre_request: true'), 'прежнее тело pre_request возвращено (предел времени вошедшему — 30 с на любом пути)')
      assert.equal(sql(preIsOld()), 'pre_request: false', 'после отмены транзакции — новое тело')
      assert.equal(sql(state), '16|1|1|true|true|true', 'после отмены транзакции всё на месте: 3 + 13 функций')
    })

    it('файлов книг нет — правило возвращено к тексту до миграции; без отметки служебной операции откат останавливается; повторное применение собирает ветку заново', () => {
      // Без отметки (строка убрана): под FORCE RLS копия тела pre_request не видна — откат останавливается, а не ломает запросы шлюза
      // (иначе pre_request осталась бы без помощника, который удаляется следом).
      const noMark = errOf(run(`BEGIN;\nDELETE FROM public.s3_documents WHERE doc_category = 'ref_exchange';\n${asOwner}\n${rollback(false)}\nROLLBACK;`))
      assert.equal(noMark.code, 'P0001')
      assert.match(noMark.message, /нет копии прежнего тела osp_private\.pre_request\(\)/)
      assert.equal(sql(`select pg_get_functiondef('osp_private.pre_request()'::regprocedure) like '%rx_timeout%'`), 't', 'остановленный откат ничего не изменил')
      const out = must(`BEGIN;
        DELETE FROM public.s3_documents WHERE doc_category = 'ref_exchange';
        ${asOwner}
        ${rollback()}
        select 'после отката: ' || (${state});
        select 'правило как до миграции: ' || (${same})::text;
        ${preIsOld()};
        ${rollback()}
        ${read(MIGRATION)}
        select 'после повторного применения: ' || (${state});
        ${preIsOld()};
        ROLLBACK;`)
      assert.deepEqual(out.filter((l) => /^(после|правило|pre_request)/.test(l)), [
        'после отката: 0|0|0|true|true|false', 'правило как до миграции: true', 'pre_request: true',
        'после повторного применения: 16|1|1|true|true|true', 'pre_request: false'])
      assert.equal(sql(state), '16|1|1|true|true|true')
    })
  })

  // ── Замер предела ───────────────────────────────────────────────────────────────────────────────
  // Как шлюз: вызов идёт под ролью authenticated, и ОТДЕЛЬНОЙ командой до него osp_private.pre_request() (миграция, п. 8) ставит
  // statement_timeout: 120 с на путях записи и отмены обмена (request.path, как у PostgREST), 30 с на других; SET statement_timeout в
  // определении функции таймер вызова не продлевает. Замер — под ролью вошедшего, порог теста — 60 с (половина предела), тело — меньше
  // 50 МБ. У контрагентов и объектов на каждой строке отрабатывают триггеры аудита (osp_data_audit, audit_log_stamp), у СУ-10 —
  // триггеры названий и уникальный индекс.
  describe('замер: 25 000 строк по каждому виду (роль authenticated, pre_request из миграции: предел записи и отмены 120 с)', { timeout: 3600000 }, () => {
    const results = []
    const FILE = (n = 25000) => `{"name": "замер.xlsx", "rows_total": ${n}, "excluded": 0}`
    const prepare = (rowsSql) => {
      const out = must(`drop table if exists public.rx_measure;
        create unlogged table public.rx_measure as select ${rowsSql} as payload;
        grant select on public.rx_measure to rx_probe;
        select octet_length(payload::text) from public.rx_measure;`)
      return Number(out.at(-1))
    }
    // Вызов под пределом шлюза. Путь запроса, как у PostgREST, — в request.path (его читает pre_request из миграции). Оборван по таймеру
    // (57014) — отмечаем и повторяем с большим пределом, чтобы узнать настоящее время.
    const script = (path, statement, extend) => `BEGIN;
SET LOCAL ROLE rx_probe;
SET LOCAL "request.jwt.claims" = '${JSON.stringify(claims(P.admin))}';
SET LOCAL "request.path" = '${path}';
select osp_private.pre_request();
select current_setting('statement_timeout');
${extend ? "SET LOCAL statement_timeout = '900s';" : ''}
select clock_timestamp() as t0 \\gset
${statement.trim().replace(/;?$/, ';')}
select round(extract(epoch from clock_timestamp() - :'t0'::timestamptz)::numeric, 2);
COMMIT;`
    const timed = (fn, statement) => {
      const path = `/rpc/${fn}`
      let r = run(script(path, statement, false))
      let cancelled = false
      if (!r.ok && /canceling statement due to statement timeout/.test(r.err)) {
        cancelled = true
        r = run(script(path, statement, true))
      }
      assert.ok(r.ok, r.err.split('\n').find((l) => /ERROR/.test(l)) || r.err)
      assert.equal(r.out[0], '2min', 'предел вызова записи и отмены — 120 с, от pre_request, как у шлюза')
      return { result: JSON.parse(r.out[1]), secs: Number(r.out.at(-1)), cancelled }
    }
    // step — «вид: операция», round — «без ANALYZE» / «после ANALYZE»: обе цифры печатаются в таблице.
    let round = ''
    const measureApply = (step, kind, rowsSql) => {
      const bytes = prepare(rowsSql)
      const r = timed('ref_exchange_apply', `select public.ref_exchange_apply('${kind}', '${FILE()}', (select payload from public.rx_measure))::text`)
      results.push({ step, round, secs: r.secs, bytes, cancelled: r.cancelled })
      return { ...r, bytes, title: `${step} [${round}]` }
    }
    const measureRevert = (step, id) => {
      const r = timed('ref_exchange_revert', `select public.ref_exchange_revert('${id}')::text`)
      results.push({ step, round, secs: r.secs, bytes: 0, cancelled: r.cancelled })
      return { ...r, title: `${step} [${round}]` }
    }
    const expectCols = (kind, alias = 'k') => `jsonb_build_object(${TRACKED[kind].map((c) => `'${c}', ${alias}.${c}`).join(', ')})`
    const LIMIT_SECS = 60 // половина предела вызова (120 с)
    const LIMIT_BYTES = 50 * 1024 * 1024
    const check = (steps) => {
      const slow = steps.filter((s) => s.cancelled || s.secs >= LIMIT_SECS || (s.bytes ?? 0) >= LIMIT_BYTES)
      assert.deepEqual(slow.map((s) => `${s.title}: ${s.secs} с${s.cancelled ? ' (оборвано пределом вызова 120 с)' : ''}`), [], `не уложились в ${LIMIT_SECS} с (предел вызова записи и отмены — 120 с)`)
    }
    // Таблицы, которым после записи нужен свежий ANALYZE (план запросов к ним зависит от статистики).
    const ANALYZED = {
      kp_rates: ['public.kp_manual_rates'], supply_rates: ['osp_private.supply_registry_rates', 'public.supply_registry_imports'],
      counterparties: ['public.counterparties', 'public.counterparty_audit_log'], objects: ['public.objects'],
    }
    // Каждая операция — дважды подряд: первый круг — как после записи (статистики свежих строк нет или она устарела), второй — после
    // ANALYZE затронутых таблиц, журналов и загрузок. Плана, зависящего от статистики, время «до» и «после» не должно отличаться вдвое.
    const run4 = (kind, label, insertSql, updateSql) => {
      const steps = []
      for (round of ['без ANALYZE', 'после ANALYZE']) {
        if (round === 'после ANALYZE') must([...ANALYZED[kind], 'osp_private.ref_exchange_rows', 'public.ref_exchange_imports'].map((tb) => `analyze ${tb};`).join('\n'))
        const ins1 = measureApply(`${label}: добавление`, kind, insertSql)
        assert.deepEqual([ins1.result.added, ins1.result.updated], [25000, 0], ins1.title)
        const upd1 = measureApply(`${label}: обновление`, kind, updateSql)
        assert.deepEqual([upd1.result.added, upd1.result.updated], [0, 25000], upd1.title)
        const rev1 = measureRevert(`${label}: отмена обновления`, upd1.result.import_id)
        assert.deepEqual([rev1.result.ok, rev1.result.removed, rev1.result.restored], [true, 0, 25000], rev1.title)
        const rev2 = measureRevert(`${label}: отмена добавления`, ins1.result.import_id)
        assert.deepEqual([rev2.result.ok, rev2.result.removed, rev2.result.restored], [true, 25000, 0], rev2.title)
        steps.push(ins1, upd1, rev1, rev2)
      }
      check(steps)
    }
    after(() => {
      psqlAt(db.port, 'drop table if exists public.rx_measure')
      const byStep = new Map()
      for (const m of results) byStep.set(m.step, [...(byStep.get(m.step) || []), m])
      const rows = [...byStep].map(([step, ms]) => `  ${step}: ${ms.map((m) => `${m.secs} с${m.cancelled ? ' (оборвано)' : ''}`).join(' / ')}${ms[0].bytes ? `, тело ${(ms[0].bytes / 1024 / 1024).toFixed(1)} МБ` : ''}`)
      process.stderr.write(`\n[замер 25 000 строк, роль authenticated, pre_request из миграции, предел записи и отмены 120 с, порог теста 60 с; без ANALYZE / после ANALYZE]\n${rows.join('\n')}\n`)
    })

    it('цены КП: добавление и обновление 25 000 строк (с expect), отмена обеих загрузок', () => {
      run4('kp_rates', 'цены КП', `(select jsonb_agg(jsonb_build_object('op', 'insert', 'values', jsonb_build_object(
        'item_type', case when g % 2 = 0 then 'material' else 'work' end, 'item_name', 'Замер: материал ' || g || ' для проверки предела', 'unit', 'шт',
        'price', 100 + g::numeric / 100, 'counterparty_id', '${C.main}', 'object_id', '${O.main}', 'rate_date', '2026-10-05',
        'doc_url', 'https://disk.example/s/' || g, 'note', 'Замер, строка ' || g)) order by g) from generate_series(1, 25000) g)`,
      `(select jsonb_agg(jsonb_build_object('op', 'update', 'id', k.id, 'values', jsonb_build_object('price', k.price + 1, 'note', 'Замер: изменено'),
        'expect', ${expectCols('kp_rates')}) order by k.id) from public.kp_manual_rates k where k.item_name like 'Замер: материал %')`)
    })

    it('цены СУ-10: добавление и обновление 25 000 строк (с expect), отмена обеих загрузок', () => {
      run4('supply_rates', 'цены СУ-10', `(select jsonb_agg(jsonb_build_object('op', 'insert', 'values', jsonb_build_object(
        'source_name', 'Замер', 'item_name', 'Замер: позиция снабжения ' || g || ' для проверки предела', 'unit', 'т', 'price', 1000 + g::numeric / 100,
        'object_id', '${O.main}', 'rate_date', '2026-10-05', 'contractor_label', 'ООО Замер', 'doc_number', 'Д-' || g, 'order_number', 'З-' || g,
        'source_file', '\\\\fs\\Счета\\замер-' || g || '.pdf', 'invoice_url', 'https://disk.example/s/' || g)) order by g) from generate_series(1, 25000) g)`,
      `(select jsonb_agg(jsonb_build_object('op', 'update', 'id', k.reg_id, 'values', jsonb_build_object('price', k.price + 1, 'doc_number', 'Д-изм'),
        'expect', ${expectCols('supply_rates')}) order by k.reg_id) from osp_private.supply_registry_rates k where k.item_name like 'Замер: позиция снабжения %')`)
    })

    it('контрагенты: добавление и обновление 25 000 строк (с expect и историей), отмена обеих загрузок', () => {
      assert.equal(sql(`select count(*) from pg_trigger where tgrelid = 'public.counterparties'::regclass and tgname = 'osp_data_audit' and not tgisinternal`), '1', 'триггер аудита на стенде')
      assert.equal(sql(`select count(*) from pg_trigger where tgrelid = 'public.counterparty_audit_log'::regclass and tgname = 'audit_log_stamp' and not tgisinternal`), '1')
      run4('counterparties', 'контрагенты', `(select jsonb_agg(jsonb_build_object('op', 'insert', 'values', jsonb_build_object(
        'name', 'Замер: контрагент ' || g, 'inn', lpad(g::text, 10, '7'), 'kpp', lpad(g::text, 9, '7'), 'legal_address', 'Москва, Замерная, ' || g,
        'actual_address', 'Москва, Замерная, ' || g, 'website', 'https://zamer.example/' || g, 'department', 'Основное строительство', 'status', 'active',
        'vat_rate', 22, 'notes', 'Замер, строка ' || g)) order by g) from generate_series(1, 25000) g)`,
      `(select jsonb_agg(jsonb_build_object('op', 'update', 'id', k.id, 'values', jsonb_build_object('name', k.name || ' (изм.)', 'notes', 'Замер: изменено', 'status', 'limited'),
        'expect', ${expectCols('counterparties')}) order by k.id) from public.counterparties k where k.name like 'Замер: контрагент %')`)
    })

    it('объекты: добавление и обновление 25 000 строк (с expect), отмена обеих загрузок', () => {
      assert.equal(sql(`select count(*) from pg_trigger where tgrelid = 'public.objects'::regclass and tgname = 'trg_sync_tenders_department' and not tgisinternal`), '1')
      run4('objects', 'объекты', `(select jsonb_agg(jsonb_build_object('op', 'insert', 'values', jsonb_build_object(
        'name', 'Замер: объект ' || g, 'address', 'Москва, Замерная, ' || g, 'status', 'main_construction', 'description', 'Замер, строка ' || g,
        'developer', 'ООО Замер Застройщик', 'design', 'ООО Замер Проект', 'planned_start_date', '2027-01-15', 'planned_end_date', '2028-06-30',
        'budget', 1000000 + g, 'total_area', 1000 + g::numeric / 100, 'email', 'o' || g || '@example.invalid', 'map_link', 'https://maps.example/o' || g,
        'latitude', 55.75, 'longitude', 37.61)) order by g) from generate_series(1, 25000) g)`,
      `(select jsonb_agg(jsonb_build_object('op', 'update', 'id', k.id, 'values', jsonb_build_object('name', k.name || ' (изм.)', 'status', 'warranty_service', 'budget', k.budget + 1),
        'expect', ${expectCols('objects')}) order by k.id) from public.objects k where k.name like 'Замер: объект %')`)
    })
  })
})
