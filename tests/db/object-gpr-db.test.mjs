// 20270313_object_gpr (этап 2 плана .local/gpr-plan-2026-12-08.md, только база Яндекса) на слепке схемы прода (Docker):
// вкладка «ГПР» карточки объекта — редакции графика ДГП, строки, договоры подряда и этапы. Слепок — Supabase-вариант, поэтому до
// миграции на него накатывается мини-заготовка базы Яндекса: закрытая схема osp_private (bypass, role_in), osp_meta.policy_roles,
// охват по объектам (первая часть 20270120).
// Проверяем:
//   • файлы: без BEGIN/COMMIT, команд psql и ролей Supabase; таблицы портала не меняются; в шлюзе — только чтение пяти таблиц и
//     вызов семи функций вошедшему, подрядчику и анониму ничего;
//   • проверка для прода до миграции — FAIL, а не ошибка; .check.sql и проверка для прода после — все OK; повтор безопасен;
//   • правила по строкам: чтение — просмотр или правка «Объектов» и объект в охвате; прямая вставка, изменение и удаление под токеном
//     — отказ (у вошедшего, у администратора);
//   • отказы функций: без входа, не authenticated, подрядчик, заблокированный, без права, без правки, вне охвата, чужие id;
//   • приёмка ТЗ п. 4 на уровне данных: импорт 265 строк, сотрудник А сохраняет ДЕМО-01 с этапом до 22.04.2027, сотрудник Б видит
//     этап, сотрудник с охватом другого объекта — нет; повторный импорт — «Изменений нет» без ДС;
//   • ДС правкой строк и новыми файлами (MD, прототип, Excel): прежняя редакция в архиве, вид строки пересчитан, этапы на месте,
//     пропавшие — в ответе, новые ключи r<N>-…, сопоставление, листы, уточнённые наименования, перенос полей;
//   • договоры: право «Договоры», договор этого объекта / dp / не удалён, основание (документ, файл этого договора), версия;
//     состояния active / deleted / moved / missing, других полей нет;
//   • гонки (в том числе настоящие, двумя сеансами), источник листов, удаление графика;
//   • удаление документа, файла, договора и объекта при живом ГПР; откат и повторное применение.
// Нужны Docker и psql. Люди, объекты, номера и данные графика вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from './lib/stand.mjs'
import { candidateMigrations } from './lib/rights.mjs'

const NAME = '20270313_object_gpr'
const file = (...p) => path.join(ROOT, ...p)
const MIGRATION = file('migration', 'yandex', `${NAME}.sql`)
const CHECK = file('migration', 'yandex', `${NAME}.check.sql`)
const BACKUP_CHECK = file('migration', 'backup', 'checks', `${NAME}.sql`)
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (text) => text.replace(/--.*$/gm, '')

const TABLES = ['gpr_revisions', 'gpr_revision_sheets', 'gpr_rows', 'gpr_contracts', 'gpr_stages']
const FUNCTIONS = ['gpr_import', 'gpr_revise', 'gpr_contract_save', 'gpr_source_set', 'gpr_contract_delete', 'gpr_contract_states', 'gpr_delete']

const lit = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
const jlit = (v) => (v === null || v === undefined ? 'null' : `${lit(JSON.stringify(v))}::jsonb`)
let idCounter = 0
const newId = (prefix = 'gpr') => {
  const p = [...prefix].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).padStart(8, '0').slice(-8)
  return `${p}-0000-4000-8000-${(++idCounter + 0x100).toString(16).padStart(12, '0')}`
}
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const S = {} // общее состояние сценариев: идентификаторы редакций, документов и договоров

// ── Вымышленный график той же формы, что у пилота: 265 строк, до четырёх уровней, позиция 9 — код 02.04 с окончанием 15.04.2027 ──
// 257 работ с периодом, 4 вехи (одна дата), 3 «конфликта» (окончание раньше начала), 1 строка без дат; два соседних кода 09.01.01;
// у позиции 17 наименование уточнено по подписанному листу (name_clarified).
export function buildFixture() {
  const rows = []
  const pad = (n) => String(n).padStart(2, '0')
  const add = (code, name) => rows.push({ code, name })
  add('01', 'Подготовительный период')
  for (let k = 1; k <= 3; k++) add(`01.${pad(k)}`, `Организация площадки, этап ${k}`)
  add('02', 'Земляные работы')
  for (let k = 1; k <= 4; k++) add(`02.${pad(k)}`, `Земляные работы, участок ${k}`)
  for (let s = 3; rows.length < 265; s++) {
    const sec = pad(s)
    add(sec, `Раздел ${sec}`)
    for (let a = 1; a <= 5 && rows.length < 265; a++) {
      const c1 = `${sec}.${pad(a)}`
      add(c1, `Работы ${c1}`)
      for (let b = 1; b <= 3 && rows.length < 265; b++) {
        const c2 = `${c1}.${pad(b)}`
        add(c2, `Монтаж ${c2}`)
        if (b === 1) for (let c = 1; c <= 2 && rows.length < 265; c++) add(`${c2}-${c}`, `Отделка ${c2}-${c}`)
      }
    }
  }
  rows.length = 265
  const parentCode = (code) => { const m = /^(.*)[.-][^.-]+$/.exec(code); return m ? m[1] : null }
  const last = new Map()
  const out = rows.map((r, i) => {
    const line = 4400 + 3 * (i + 1)
    const pc = parentCode(r.code)
    const row = {
      source_id: `a3-${line}`, parent_source_id: pc && last.has(pc) ? last.get(pc) : null, sort_no: i + 1, pos_no: String(i + 1),
      code: r.code, work_type: i % 4 === 0 ? 'СМР' : 'Общестрой', name: `${r.name} (№ ${i + 1})`,
      start: null, end: null, sheet: 139 + Math.floor(i / 54), md_line: line, md_text: `| ${i + 1} | ${r.code} | ${r.name} |`, name_clarified: false,
    }
    last.set(r.code, row.source_id)
    const start = addDays('2027-01-04', (i * 2) % 150)
    row.start = start
    row.end = addDays(start, 14 + (i % 40))
    return row
  })
  const set = (i, patch) => Object.assign(out[i], patch)
  set(8, { name: 'Демонтаж ограждения котлована', start: '2027-01-04', end: '2027-04-15' })
  for (const i of [68, 102, 119]) set(i, { start: '2027-05-20', end: '2027-05-10' })
  set(200, { start: null, end: null })
  set(30, { end: null })
  set(90, { end: null })
  set(150, { start: null })
  set(230, { start: null })
  set(16, { name: 'Устройство кронштейнов фасада', name_clarified: true })
  set(151, { code: '09.01.01', name: 'Устройство перегородок, этап А' })
  set(152, { code: '09.01.01', name: 'Устройство перегородок, этап Б' })
  return out
}
const clone = (v) => JSON.parse(JSON.stringify(v))

// ── Файлы миграции, проверок, отката и шлюз (Docker не нужен) ─────────────────────────────────────────
describe('ГПР: файлы миграции, проверок, отката и шлюз', () => {
  it('миграция: без BEGIN/COMMIT, команд psql, CONCURRENTLY и ролей Supabase; повтор безопасен; таблицы портала не меняет', () => {
    const code = stripComments(read(MIGRATION))
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im)
    assert.doesNotMatch(code, /^\s*\\/m)
    assert.doesNotMatch(code, /concurrently/i)
    assert.doesNotMatch(code, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i)
    assert.doesNotMatch(code, /CREATE TABLE (?!IF NOT EXISTS)/)
    assert.doesNotMatch(code, /CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/)
    assert.doesNotMatch(code, /CREATE FUNCTION/)
    assert.doesNotMatch(code, /\b(GRANT|REVOKE)\b/)
    // Таблицы портала миграция не меняет: ни ALTER, ни триггеров, ни политик.
    assert.doesNotMatch(code, /ALTER TABLE (IF EXISTS )?public\.(contracts|object_documents|s3_documents|objects|counterparties)\b/i)
    assert.doesNotMatch(code, /CREATE TRIGGER/i)
    assert.doesNotMatch(code, /POLICY\s+\S+\s+ON\s+public\.(contracts|object_documents|s3_documents|objects)\b/i)
    // Правил записи нет: только пропуск и чтение.
    assert.doesNotMatch(code, /CREATE POLICY[^;]*FOR (INSERT|UPDATE|DELETE)\b/)
    // Все SECURITY DEFINER — с отметкой пропуска и фиксированным search_path, и только они.
    const chunks = read(MIGRATION).split(/^(?=CREATE OR REPLACE FUNCTION )/m).filter((c) => c.startsWith('CREATE OR REPLACE FUNCTION '))
    const defs = chunks.map((c) => [c, /^CREATE OR REPLACE FUNCTION ((?:public|osp_private)\.gpr_\w+)\(/.exec(c)?.[1]])
    assert.equal(defs.length, 26, `функций в файле: ${defs.length}`)
    assert.equal(defs.filter(([, fn]) => fn?.startsWith('public.')).length, 7)
    for (const [text, fn] of defs) {
      const definer = /\bSECURITY DEFINER\b/.test(text)
      assert.equal(/SET application_name = 'osp:internal'/.test(text), definer, `${fn}: отметка пропуска у SECURITY DEFINER и только у него`)
      assert.equal(definer, fn.startsWith('public.'), `${fn}: служебные — в public, помощники — в закрытой схеме`)
      assert.match(text, /SET search_path = (public, pg_temp|pg_catalog, pg_temp)/, `${fn}: search_path`)
    }
    const allow = [...read(MIGRATION).matchAll(/^-- osp:allow (table|rpc) (\w+) (.*)$/gm)].map((m) => `${m[1]} ${m[2]} ${m[3]}`)
    assert.deepEqual(allow.filter((a) => a.startsWith('table')).sort(), TABLES.map((t) => `table ${t} authenticated=select`).sort())
    assert.deepEqual(allow.filter((a) => a.startsWith('rpc')).sort(), FUNCTIONS.map((f) => `rpc ${f} authenticated`).sort())
    // Последняя дата в migration/yandex и supabase/migrations — эта (следующая после 20270312).
    const all = [...fs.readdirSync(file('migration', 'yandex')), ...fs.readdirSync(file('supabase', 'migrations'))].map((f) => f.slice(0, 8)).filter((d) => /^2027\d{4}$/.test(d))
    assert.ok(Math.max(...all.map(Number)) >= 20270313, 'дата миграции на месте')
  })

  it('проверка для прода только читает каталог; откат — без удаления таблиц и данных', () => {
    const code = stripComments(read(BACKUP_CHECK)).replace(/'(?:[^']|'')*'/g, "''").toLowerCase()
    assert.doesNotMatch(code, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke)\b/)
    assert.doesNotMatch(code, /from\s+(public\.)?gpr_/, 'таблицы ГПР закрыты правилами — проверка их не читает')
    const rb = stripComments(read(ROLLBACK))
    assert.doesNotMatch(rb, /DROP TABLE/i)
    assert.doesNotMatch(rb, /DELETE FROM public\./i)
    assert.doesNotMatch(rb, /\bTRUNCATE\b/i)
    assert.doesNotMatch(rb, /ALTER TABLE/i)
    for (const t of TABLES) assert.match(rb, new RegExp(`DROP POLICY IF EXISTS ${t}_read ON public\\.${t};`), `откат снимает правило чтения ${t}`)
    assert.match(rb, /LIKE 'gpr\\_%'/, 'откат убирает функции ГПР по имени')
  })

  it('шлюз: пять таблиц — только select вошедшему, семь функций — вошедшему; анониму и подрядчику ничего; раздел «Объекты»', () => {
    const dir = file('server', 'osp-api', 'src', 'data')
    const json = (n) => JSON.parse(read(path.join(dir, n)))
    const allow = json('allow.json')
    const sections = json('db-sections.json')
    for (const t of TABLES) {
      assert.deepEqual(allow.tables[t], { authenticated: ['select'] }, `allow.json: ${t}`)
      assert.deepEqual([sections.tables[t].insert, sections.tables[t].update, sections.tables[t].delete], ['none', 'none', 'none'], `db-sections.json: ${t} — только чтение`)
      assert.equal(sections.tables[t].read, 'sensitive')
      assert.deepEqual(sections.tables[t].select, [{ any: [['objects', 'view'], ['objects', 'edit']] }])
    }
    for (const f of FUNCTIONS) {
      assert.deepEqual(allow.rpc[f], ['authenticated'], `allow.json: ${f}`)
      assert.equal(sections.rpc[f].read, 'sensitive')
      assert.equal(sections.rpc[f].kind, f === 'gpr_contract_states' ? 'read' : 'write', f)
      assert.deepEqual(sections.rpc[f].call, f === 'gpr_contract_states' ? [{ any: [['objects', 'view'], ['objects', 'edit']] }] : [{ any: [['objects', 'edit']] }], f)
    }
    for (const name of ['allow-contractor.json', 'allow-self-contractor.json']) {
      if (!fs.existsSync(path.join(dir, name))) continue
      const text = read(path.join(dir, name))
      assert.doesNotMatch(text, /gpr_/, `${name}: подрядчику ГПР не открывается`)
    }
    assert.ok(Object.values(allow.tables).every((t) => !t.anon || ['select'].includes(t.anon[0])), 'аноним — только чтение')
    assert.ok(!allow.tables.gpr_rows.anon && !allow.rpc.gpr_import.includes('anon'))
  })
})

// ── База ────────────────────────────────────────────────────────────────────────────────────────────
describe('ГПР: миграция на слепке схемы прода', { skip: skipReason(), timeout: 1800000 }, () => {
  let db
  let tmp
  let checkBefore = ''
  let backupBefore = ''
  const env = () => ({ ...process.env, PGPASSWORD: '', PGSSLMODE: 'disable' })
  const psqlArgs = () => ['-h', '127.0.0.1', '-p', String(db.port), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1']
  const TAGS = /^(BEGIN|COMMIT|ROLLBACK|SET|DO|INSERT \d+ \d+|UPDATE \d+|DELETE \d+|SELECT \d+|ALTER TABLE|CREATE (ROLE|TABLE|INDEX|FUNCTION|TRIGGER)|DROP (TABLE|TRIGGER|FUNCTION|ROLE)|GRANT|RESET)$/
  const run = (script) => {
    const res = spawnSync('psql', [...psqlArgs(), '-f', '-'], {
      input: `\\set VERBOSITY verbose\nSET client_min_messages = warning;\n${script}\n`, encoding: 'utf8', env: env(), maxBuffer: 256 * 1024 * 1024 })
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
    return { code: m?.[1] || null, message: (m?.[2] || r.err).trim(), hint: r.err.match(/^HINT:\s+(.*)$/m)?.[1] || null }
  }
  const txn = (app, claims, text, role = null) => `BEGIN;\nSET LOCAL application_name = '${app}';\n${claims ? `SET LOCAL "request.jwt.claims" = '${JSON.stringify(claims)}';\n` : ''}${role ? `SET LOCAL ROLE ${role};\n` : ''}${text.trim().replace(/;?$/, ';')}\nCOMMIT;`
  const internal = (text) => must(txn('osp:internal', null, text)).join('\n')
  const internalJson = (text) => JSON.parse(internal(text).split('\n').filter(Boolean).at(-1))
  const sql = (text) => must(text).join('\n')
  const as = (uid, text) => must(txn('osp-api', { sub: uid, role: 'authenticated' }, text)).join('\n')
  const asJson = (uid, text) => JSON.parse(as(uid, text).split('\n').filter(Boolean).at(-1))
  const asErr = (uid, text) => errOf(run(txn('osp-api', { sub: uid, role: 'authenticated' }, text)))
  const asRole = (uid, role, text) => errOf(run(txn('osp-api', { sub: uid, role }, text)))
  // Под токеном без прав суперпользователя: правила по строкам действуют.
  const probe = (uid, text) => must(txn('osp-api', { sub: uid, role: 'authenticated' }, text, 'gpr_probe')).join('\n')
  const probeErr = (uid, text) => errOf(run(txn('osp-api', { sub: uid, role: 'authenticated' }, text, 'gpr_probe')))
  const count = (uid, table, where = 'true') => Number(probe(uid, `select count(*) from public.${table} where ${where}`).split('\n').at(-1))
  const E = (code, message, hint) => (hint === undefined ? { code, message } : { code, message, hint })
  const pick = (e) => ({ code: e.code, message: e.message })

  // Вызовы функций.
  const nj = (v) => (v === null || v === undefined ? 'null' : jlit(v))
  const importSql = (obj, expected, source, rows, { map = null, basis = null, seen = null } = {}) =>
    `select public.gpr_import(${lit(obj)}, ${lit(expected)}, ${nj(source)}, ${nj(rows)}, ${nj(map)}, ${nj(basis)}, ${nj(seen)})`
  const reviseSql = (obj, expected, basis, changes) => `select public.gpr_revise(${lit(obj)}, ${lit(expected)}, ${nj(basis)}, ${nj(changes)})`
  const saveSql = (obj, id, version, contract, stages) =>
    `select public.gpr_contract_save(${lit(obj)}, ${lit(id)}, ${version === null ? 'null' : version}, ${nj(contract)}, ${nj(stages)})`
  const sourceSql = (obj, expected, source) => `select public.gpr_source_set(${lit(obj)}, ${lit(expected)}, ${nj(source)})`
  const delContractSql = (id, version) => `select public.gpr_contract_delete(${lit(id)}, ${version === null ? 'null' : version})`
  const statesSql = (obj) => `select coalesce(jsonb_agg(to_jsonb(s) order by s.gpr_contract_id), '[]'::jsonb) from public.gpr_contract_states(${lit(obj)}) s`
  const deleteSql = (obj, expected) => `select public.gpr_delete(${lit(obj)}, ${lit(expected)})`

  // Синтетика.
  const O = {}
  const P = {}
  const seed = {
    object(name) {
      const id = newId('obj')
      internal(`INSERT INTO public.objects (id, name, address) VALUES (${lit(id)}, ${lit(name)}, 'Тест: адрес')`)
      return id
    },
    role(key, { objects = null, contracts = null, scoped = false } = {}) {
      internal(`INSERT INTO public.roles (key, label, object_scoped) VALUES (${lit(key)}, ${lit(`Тест: ${key}`)}, ${scoped})
        ON CONFLICT (key) DO UPDATE SET object_scoped = EXCLUDED.object_scoped;
        DELETE FROM public.role_permissions WHERE role = ${lit(key)} AND section IN ('objects', 'contracts');
        ${objects ? `INSERT INTO public.role_permissions (role, section, can_view, can_edit) VALUES (${lit(key)}, 'objects', true, ${objects === 'edit'});` : ''}
        ${contracts ? `INSERT INTO public.role_permissions (role, section, can_view, can_edit) VALUES (${lit(key)}, 'contracts', true, ${contracts === 'edit'});` : ''}`)
      return key
    },
    user({ role, objects = 'view', contracts = null, approved = true, blocked = false, objectIds = [], scoped = false, counterparty = null, fullName = 'Тестов Т. Т.' }) {
      const id = newId('usr')
      seed.role(role, { objects, contracts, scoped })
      internal(`INSERT INTO public.user_roles (user_id, role, is_approved, is_blocked, full_name, email, counterparty_id, object_ids)
        VALUES (${lit(id)}, ${lit(role)}, ${approved && !blocked}, ${blocked}, ${lit(fullName)}, ${lit(`u${idCounter}@example.invalid`)}, ${lit(counterparty)},
                array[${objectIds.map(lit).join(',')}]::uuid[])`)
      return id
    },
    admin() {
      const id = newId('adm')
      internal(`INSERT INTO public.roles (key, label) VALUES ('admin', 'Администратор') ON CONFLICT (key) DO NOTHING;
        INSERT INTO public.user_roles (user_id, role, is_approved, full_name, email) VALUES (${lit(id)}, 'admin', true, 'Админов А. А.', 'adm@example.invalid')`)
      return id
    },
    counterparty(name = 'ООО Тест Подряд') {
      const id = newId('cp')
      internal(`INSERT INTO public.counterparties (id, name) VALUES (${lit(id)}, ${lit(name)})`)
      return id
    },
    contract({ objectId, number, date = '2027-02-01', counterparty, recordType = 'dp', parent = null }) {
      const id = newId('ctr')
      internal(`INSERT INTO public.contracts (id, contract_number, contract_date, object_id, counterparty_id, record_type, parent_contract_id)
        VALUES (${lit(id)}, ${lit(number)}, ${lit(date)}, ${lit(objectId)}, ${lit(counterparty)}, ${lit(recordType)}, ${lit(parent)})`)
      return id
    },
    doc(objectId, type, name, { number = null, date = null, parent = null } = {}) {
      const id = newId('odc')
      internal(`INSERT INTO public.object_documents (id, object_id, document_type, name, document_number, document_date, parent_document_id)
        VALUES (${lit(id)}, ${lit(objectId)}, ${lit(type)}, ${lit(name)}, ${lit(number)}, ${lit(date)}, ${lit(parent)})`)
      return id
    },
    file(ownerType, ownerId, fileName = 'лист.pdf', category = 'general') {
      const id = newId('s3d')
      internal(`INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category)
        VALUES (${lit(id)}, ${lit(ownerType)}, ${lit(ownerId)}, ${lit(`test/${id}.pdf`)}, ${lit(fileName)}, ${lit(category)})`)
      return id
    },
  }
  const revOf = (obj) => internal(`select id from public.gpr_revisions where object_id = ${lit(obj)} and status = 'active'`) || null
  const revNo = (id) => Number(internal(`select revision_no from public.gpr_revisions where id = ${lit(id)}`))
  const rowsOf = (rev) => internalJson(`select coalesce(jsonb_agg(to_jsonb(r) order by r.sort_no), '[]'::jsonb) from public.gpr_rows r where r.revision_id = ${lit(rev)}`)
  const keyBy = (rows, f) => Object.fromEntries(rows.map((r) => [f(r), r]))
  const seenOf = (obj) => internalJson(`select jsonb_build_object('count', (select count(*) from public.gpr_stages where object_id = ${lit(obj)}),
    'changed_at', (select max(updated_at) from public.gpr_contracts where object_id = ${lit(obj)}))`)
  const msOf = (seen) => (seen.changed_at ? { ...seen, changed_at: new Date(seen.changed_at).toISOString() } : seen) // как после JS Date: до миллисекунды

  const FIX = buildFixture()
  const protoSource = (extra = {}) => ({
    format: 'prototype', title: 'Приложение № 3 к ДГП № 77 от 15.01.2026', contract_no: '77', contract_date: '2026-01-15', basis_label: 'Первоначальное подписание',
    milestones: [{ no: '3.2.1', label: 'Начало работ', date: '2027-01-04' }, { no: '3.2.2', label: 'Завершение работ', date: '2028-06-30' }],
    source_lines: { 314: '| 3.2.1. | Начало работ | 04.01.2027 |', 4854: 'Примечание к приложению (вымышленное)' }, ...extra })
  // Файл «как из портала» по записанной редакции: ключи — source_id, порядок и родители — как есть; patch(rows) правит копию.
  const fileOf = (rev, { idOf = (r) => r.row_key } = {}) => {
    const stored = rowsOf(rev)
    return stored.map((r) => ({ source_id: idOf(r), parent_source_id: r.parent_key ? idOf(stored.find((p) => p.row_key === r.parent_key)) : null,
      sort_no: r.sort_no, pos_no: r.pos_no, code: r.code, work_type: r.work_type, name: r.name, start: r.start_date, end: r.end_date,
      sheet: r.sheet, md_line: r.md_line, md_text: r.md_text, name_clarified: r.name_clarified }))
  }

  // Таблицы и функции ГПР — у учётки без прав суперпользователя и без обхода правил (на проде одна такая учётка, FORCE RLS действует и
  // на неё): записи функций проходят только через пропуск application_name = 'osp:internal'. Остальным таблицам, которые читают функции,
  // как на проде, выдано правило пропуска. Вызывается после каждого применения миграции (создание функций выдаёт владельца заново).
  const handOver = () => psqlAt(db.port, `
    DO $o$ DECLARE t text; f record; BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gpr_owner') THEN
        CREATE ROLE gpr_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;
        GRANT USAGE, CREATE ON SCHEMA public, osp_private TO gpr_owner;
        GRANT USAGE ON SCHEMA auth, osp_meta TO gpr_owner;
      END IF;
      FOREACH t IN ARRAY ARRAY['user_roles', 'objects', 'contracts', 'counterparties', 'object_documents', 's3_documents'] LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS osp_internal ON public.%I', t);
        EXECUTE format('CREATE POLICY osp_internal ON public.%I FOR ALL TO PUBLIC USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()))', t);
      END LOOP;
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO gpr_owner;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public, auth, osp_private TO gpr_owner;
      FOR f IN SELECT c.oid::regclass AS tbl FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname LIKE 'gpr\_%' AND c.relkind = 'r' LOOP
        EXECUTE format('ALTER TABLE %s OWNER TO gpr_owner', f.tbl);
      END LOOP;
      FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
               WHERE p.pronamespace IN ('public'::regnamespace, 'osp_private'::regnamespace) AND p.proname LIKE 'gpr\_%' LOOP
        EXECUTE format('ALTER FUNCTION %s OWNER TO gpr_owner', f.sig);
      END LOOP;
    END $o$;`)

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-gpr-db-'))
    db = startSnapshot()
    for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
    for (const m of candidateMigrations()) {
      psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
    }
    psqlAt(db.port, `
      CREATE SCHEMA IF NOT EXISTS osp_private;
      CREATE SCHEMA IF NOT EXISTS osp_meta;
      CREATE TABLE IF NOT EXISTS osp_meta.policy_roles (schema_name text NOT NULL, table_name text NOT NULL, policy_name text NOT NULL, roles text[] NOT NULL,
        PRIMARY KEY (schema_name, table_name, policy_name));
      CREATE OR REPLACE FUNCTION osp_private.bypass() RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' OR coalesce(auth.role(), '') = 'service_role' $$;
      CREATE OR REPLACE FUNCTION osp_private.role_in(VARIADIC p_roles text[]) RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(nullif(auth.role(), ''), 'anon') = ANY (p_roles) $$;`)
    const scope = read(file('migration', 'yandex', '20270120_object_scope_files.sql'))
    const part = path.join(tmp, 'scope-part.sql')
    fs.writeFileSync(part, scope.slice(0, scope.indexOf('-- ── 2. Договоры и привязанное к ним')))
    psqlAt(db.port, null, { file: part })
    backupBefore = psqlAt(db.port, null, { file: BACKUP_CHECK })
    checkBefore = psqlAt(db.port, null, { file: CHECK })
    psqlAt(db.port, null, { file: MIGRATION })
    handOver()
    // Учётка без прав суперпользователя: на ней правила по строкам действуют (как на вошедшем через шлюз).
    psqlAt(db.port, `
      CREATE ROLE gpr_probe NOLOGIN IN ROLE authenticated;
      GRANT USAGE ON SCHEMA public, auth, osp_private TO gpr_probe;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ${TABLES.map((t) => `public.${t}`).join(', ')} TO gpr_probe;`)

    O.a = seed.object('Тест: ЖК Альфа')
    O.b = seed.object('Тест: ЖК Бета')
    O.c = seed.object('Тест: ЖК Гамма')
    O.d = seed.object('Тест: ЖК Дельта')
    O.e = seed.object('Тест: ЖК Эпсилон')
    const cp = seed.counterparty('ООО Тест Подряд')
    P.cp = cp
    P.admin = seed.admin()
    P.editA = seed.user({ role: 'gpr_edit', objects: 'edit', objectIds: [O.a, O.c, O.d, O.e], fullName: 'Правкин П. П.' })
    P.editC = seed.user({ role: 'gpr_edit_ctr', objects: 'edit', contracts: 'view', objectIds: [O.a, O.c, O.d, O.e], fullName: 'Договоров Д. Д.' }) // сотрудник А
    P.viewA = seed.user({ role: 'gpr_view', objects: 'view', objectIds: [O.a, O.c, O.d, O.e], fullName: 'Смотров С. С.' }) // сотрудник Б
    P.editB = seed.user({ role: 'gpr_edit', objects: 'edit', objectIds: [O.b], fullName: 'Другов Д. Д.' }) // охват другого объекта
    P.editAll = seed.user({ role: 'gpr_edit_all', objects: 'edit' })
    P.scopedNone = seed.user({ role: 'gpr_scoped', objects: 'edit', scoped: true })
    P.none = seed.user({ role: 'gpr_none', objects: null, objectIds: [O.a] })
    P.contractor = seed.user({ role: 'contractor', objects: 'edit', counterparty: cp, objectIds: [O.a] })
    P.blocked = seed.user({ role: 'gpr_edit', objects: 'edit', blocked: true, objectIds: [O.a] })
    P.pending = seed.user({ role: 'gpr_edit', objects: 'edit', approved: false, objectIds: [O.a] })
    P.unknown = newId('usr')
  })
  after(() => {
    db?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('проверка для прода: до миграции — FAIL, а не ошибка; после — все OK (и .check.sql миграции — все OK); повтор безопасен', () => {
    for (const out of [backupBefore, checkBefore]) {
      assert.match(out, /^FAIL /m)
      assert.ok(out.split('\n').every((l) => /^(OK|FAIL) /.test(l)), out)
    }
    const after = psqlAt(db.port, null, { file: BACKUP_CHECK })
    assert.doesNotMatch(after, /^FAIL/m, after)
    assert.equal(after.split('\n').filter((l) => l.startsWith('OK ')).length, 5, after)
    for (const searchPath of ['public', '"$user", public']) {
      const out = must(`SET search_path = ${searchPath};\nSET application_name = 'osp:internal';\n${read(CHECK)}`).join('\n')
      assert.doesNotMatch(out, /^FAIL/m, out)
      assert.equal(out.split('\n').filter((l) => l.startsWith('OK ')).length, 9, out)
    }
    // Индексы связей (удаление редакции, объекта, договора идёт без полного просмотра): частичные, по ссылкам с обнулением.
    const idx = sql(`select string_agg(indexname || ':' || (indexdef like '%WHERE%IS NOT NULL%')::text, ',' order by indexname) from pg_indexes
      where schemaname = 'public' and indexname in ('gpr_rows_sheet_revision_idx', 'gpr_rows_changed_revision_idx', 'gpr_contracts_contract_idx')`)
    assert.equal(idx, 'gpr_contracts_contract_idx:true,gpr_rows_changed_revision_idx:true,gpr_rows_sheet_revision_idx:true')
    // Повторное применение ничего не ломает.
    psqlAt(db.port, null, { file: MIGRATION })
    assert.doesNotMatch(psqlAt(db.port, null, { file: BACKUP_CHECK }), /^FAIL/m)
    assert.equal(sql(`select count(*) from pg_policies where schemaname = 'public' and tablename like 'gpr\\_%'`), '10')
  })

  it('правила по строкам: у всех таблиц — пропуск и чтение, правил записи нет; запись под токеном (в том числе администратора) — отказ', () => {
    // Таблицы и все функции ГПР (обе схемы) принадлежат учётке без прав суперпользователя и без обхода правил; FORCE RLS действует на неё.
    assert.equal(sql(`select count(*) from pg_class c join pg_roles r on r.oid = c.relowner where c.relname like 'gpr\\_%' and c.relkind = 'r'
      and c.relnamespace = 'public'::regnamespace and (r.rolsuper or r.rolbypassrls or not c.relforcerowsecurity)`), '0')
    assert.equal(sql(`select count(*) from pg_class c where c.relname like 'gpr\\_%' and c.relkind = 'r' and c.relnamespace = 'public'::regnamespace`), '5')
    assert.equal(sql(`select count(*) from pg_proc p join pg_roles r on r.oid = p.proowner where p.proname like 'gpr\\_%'
      and p.pronamespace in ('public'::regnamespace, 'osp_private'::regnamespace) and (r.rolsuper or r.rolbypassrls)`), '0')
    assert.equal(sql(`select count(*) from pg_proc p where p.proname like 'gpr\\_%' and p.pronamespace in ('public'::regnamespace, 'osp_private'::regnamespace)`), '26')
    for (const t of TABLES) {
      assert.equal(sql(`select relrowsecurity::text || relforcerowsecurity::text || (select string_agg(polname || ':' || polcmd::text, ',' order by polname) from pg_policy where polrelid = c.oid)
        from pg_class c where oid = 'public.${t}'::regclass`), `truetrue${t}_read:r,osp_internal:*`, t)
    }
    // Без пропуска и без токена строк не видно.
    for (const t of TABLES) assert.equal(sql(`SET ROLE gpr_probe;\nSET application_name = 'osp-api';\nselect count(*) from public.${t}`), '0')
    // Прямая запись под токеном: вставка — отказ правил; изменение и удаление — ни одной строки (правил нет).
    const o = O.c
    for (const uid of [P.editA, P.editC, P.admin, P.editAll]) {
      for (const stmt of [
        `insert into public.gpr_revisions (object_id, revision_no, format, fingerprint, row_count) values (${lit(o)}, 1, 'md', repeat('a', 64), 1)`,
        `insert into public.gpr_contracts (object_id, contract_number) values (${lit(o)}, 'Х-1')`,
        `insert into public.gpr_stages (object_id, gpr_contract_id, name, start_date, end_date, row_key) values (${lit(o)}, gen_random_uuid(), 'x', '2027-01-01', '2027-01-02', 'k')`,
        `insert into public.gpr_rows (object_id, revision_id, row_key, sort_no, name, kind) values (${lit(o)}, gen_random_uuid(), 'k', 1, 'x', 'undated')`,
        `insert into public.gpr_revision_sheets (object_id, revision_id, page) values (${lit(o)}, gen_random_uuid(), 1)`,
      ]) {
        const e = probeErr(uid, stmt)
        assert.equal(e.code, '42501', stmt)
        assert.match(e.message, /row-level security/)
      }
    }
    assert.equal(sql(`select count(*) from public.gpr_revisions`), '0')
  })

  it('функции: без входа, не authenticated, подрядчик, заблокированный, неодобренный, без права, без правки, неизвестный — forbidden; вне охвата и нет объекта — not_found', () => {
    const dummyRows = [{ source_id: 'x1', parent_source_id: null, sort_no: 1, pos_no: '1', code: '01', work_type: 'СМР', name: 'Работа', start: '2027-01-01', end: '2027-02-01' }]
    const calls = {
      gpr_import: (o) => importSql(o, null, protoSource(), dummyRows),
      gpr_revise: (o) => reviseSql(o, newId('rev'), { document_id: newId('doc') }, [{ row_key: 'x1', start: '2027-01-01', end: '2027-01-05' }]),
      gpr_contract_save: (o) => saveSql(o, null, null, { contract_id: newId('ctr') }, []),
      gpr_source_set: (o) => sourceSql(o, newId('rev'), { sheet_mode: 'document' }),
      gpr_delete: (o) => deleteSql(o, newId('rev')),
    }
    const denied = [P.contractor, P.blocked, P.pending, P.none, P.viewA, P.unknown]
    for (const [fn, call] of Object.entries(calls)) {
      for (const uid of denied) assert.deepEqual(pick(asErr(uid, call(O.a))), { code: 'GP403', message: 'forbidden' }, `${fn} от ${uid}`)
      assert.deepEqual(pick(errOf(run(txn('osp-api', null, call(O.a))))), { code: 'GP403', message: 'forbidden' }, `${fn}: без токена`)
      for (const role of ['anon', 'service_role', '']) {
        assert.deepEqual(pick(asRole(P.editA, role, call(O.a))), { code: 'GP403', message: 'forbidden' }, `${fn}: роль токена «${role}»`)
      }
      // Вне охвата и несуществующий объект — одинаково, без подробностей.
      assert.deepEqual(pick(asErr(P.editB, call(O.a))), { code: 'GP404', message: 'not_found' }, `${fn}: вне охвата`)
      assert.deepEqual(pick(asErr(P.scopedNone, call(O.a))), { code: 'GP404', message: 'not_found' }, `${fn}: роль «по объектам» без объектов`)
      assert.deepEqual(pick(asErr(P.editA, call(newId('obj')))), { code: 'GP404', message: 'not_found' }, `${fn}: нет объекта`)
    }
    assert.deepEqual(pick(asErr(P.contractor, delContractSql(newId('gc'), 1))), { code: 'GP403', message: 'forbidden' })
    assert.deepEqual(pick(asErr(P.viewA, delContractSql(newId('gc'), 1))), { code: 'GP403', message: 'forbidden' })
    assert.deepEqual(pick(asErr(P.editA, delContractSql(newId('gc'), 1))), { code: 'GP404', message: 'not_found' })
    // Чтение состояния договоров: просмотр достаточно, подрядчик, без права, вне охвата — нет.
    assert.deepEqual(asJson(P.viewA, statesSql(O.a)), [])
    for (const uid of [P.contractor, P.blocked, P.pending, P.none, P.unknown]) assert.equal(asErr(uid, statesSql(O.a)).code, 'GP403')
    assert.equal(asErr(P.editB, statesSql(O.a)).code, 'GP404')
    // Администратор и сотрудник без охвата-ограничения объект видят.
    assert.deepEqual(asJson(P.admin, statesSql(O.a)), [])
    assert.deepEqual(asJson(P.editAll, statesSql(O.b)), [])
    assert.equal(sql(`select count(*) from public.gpr_revisions`), '0', 'отказы ничего не записали')
  })

  it('приёмка ТЗ п. 4 на уровне данных: импорт 265 строк; сотрудник А сохраняет ДЕМО-01 (этап до 22.04.2027), Б видит, чужой охват — нет; повтор — «Изменений нет»', () => {
    // Листы 139–143 — файлы объекта.
    const sheets = [139, 140, 141, 142, 143].map((page) => ({ page, s3_document_id: seed.file('object', O.a, `лист-${page}.pdf`, 'gpr_sheet') }))
    S.sheets1 = sheets
    const r1 = asJson(P.editC, importSql(O.a, null, protoSource({ sheets }), FIX))
    assert.deepEqual([r1.created, r1.revision_no, r1.rows, r1.matched, r1.added, r1.removed, r1.changed, r1.missing_stages], [true, 1, 265, 0, 265, 0, 0, []])
    S.rev1 = r1.revision_id
    assert.equal(revOf(O.a), S.rev1)
    const rows = rowsOf(S.rev1)
    assert.equal(rows.length, 265)
    const kinds = Object.fromEntries(['period', 'milestone', 'conflict', 'undated'].map((k) => [k, rows.filter((r) => r.kind === k).length]))
    assert.deepEqual(kinds, { period: 257, milestone: 4, conflict: 3, undated: 1 })
    assert.ok(rows.every((r) => r.row_key === r.source_id && r.sheet_revision_id === S.rev1 && r.changed_revision_id === null && r.object_id === O.a))
    assert.deepEqual(rows.map((r) => r.sort_no), FIX.map((r) => r.sort_no))
    assert.equal(rows.filter((r) => r.name_clarified).length, 1)
    const pos9 = rows.find((r) => r.pos_no === '9')
    assert.deepEqual([pos9.code, pos9.start_date, pos9.end_date, pos9.kind, pos9.row_key], ['02.04', '2027-01-04', '2027-04-15', 'period', FIX[8].source_id])
    assert.equal(pos9.parent_key, rows.find((r) => r.code === '02').row_key, 'родитель — по коду')
    S.key9 = pos9.row_key
    const rev = internalJson(`select to_jsonb(r) from public.gpr_revisions r where id = ${lit(S.rev1)}`)
    assert.deepEqual([rev.status, rev.revision_no, rev.format, rev.row_count, rev.basis_label, rev.title, rev.contract_no, rev.contract_date, rev.created_by_name, rev.replaced_revision_id],
      ['active', 1, 'prototype', 265, 'Первоначальное подписание', 'Приложение № 3 к ДГП № 77 от 15.01.2026', '77', '2026-01-15', 'Договоров Д. Д.', null])
    assert.equal(rev.milestones.length, 2)
    assert.equal(rev.source_lines['314'], '| 3.2.1. | Начало работ | 04.01.2027 |')
    assert.match(rev.fingerprint, /^[0-9a-f]{64}$/)
    assert.equal(internal(`select osp_private.gpr_revision_fingerprint(${lit(S.rev1)})`), rev.fingerprint, 'отпечаток записанной редакции пересчитывается так же')
    assert.equal(rev.source_fingerprint, rev.fingerprint, 'сохранено как в файле: отпечатки одинаковы')
    assert.equal(internal(`select count(*) from public.gpr_revision_sheets where revision_id = ${lit(S.rev1)} and s3_document_id is not null and file_name like 'лист-%'`), '5')

    // ДЕМО-01 в реестре; сотрудник А сохраняет его с этапом до 22.04.2027 на 02.04.
    S.demo = seed.contract({ objectId: O.a, number: 'ДЕМО-01', date: '2027-02-01', counterparty: P.cp })
    const stage = { name: 'Демонтаж ограждения (ДЕМО-01)', start: '2027-01-04', end: '2027-04-22', row_key: S.key9, sort: 1 }
    const saved = asJson(P.editC, saveSql(O.a, null, null, { contract_id: S.demo, basis_note: 'вымышленное основание' }, [stage]))
    assert.deepEqual([saved.row_version, saved.contract_id, saved.contract_number, saved.contract_date, saved.counterparty_name, saved.stages.length],
      [1, S.demo, 'ДЕМО-01', '2027-02-01', 'ООО Тест Подряд', 1])
    S.gc1 = saved.id
    // Сотрудник Б (просмотр «Объектов», без права «Договоры») видит этап, слепок договора и отклонение «+7 дней».
    assert.equal(count(P.viewA, 'gpr_stages', `row_key = ${lit(S.key9)} and end_date = '2027-04-22'`), 1)
    assert.equal(probe(P.viewA, `select s.end_date - r.end_date from public.gpr_stages s join public.gpr_rows r on r.row_key = s.row_key and r.revision_id = ${lit(S.rev1)}`).split('\n').at(-1), '7')
    assert.equal(probe(P.viewA, `select contract_number || '|' || contract_date || '|' || counterparty_name from public.gpr_contracts`).split('\n').at(-1), 'ДЕМО-01|2027-02-01|ООО Тест Подряд')
    assert.equal(count(P.viewA, 'gpr_rows'), 265)
    assert.equal(count(P.viewA, 'gpr_revisions'), 1)
    assert.equal(count(P.viewA, 'gpr_revision_sheets'), 5)
    // У Б нет права «Договоры»: состояние и подпись договора он получает через функцию (в ней только пять полей).
    const states = asJson(P.viewA, statesSql(O.a))
    assert.deepEqual(states, [{ gpr_contract_id: S.gc1, number: 'ДЕМО-01', date: '2027-02-01', counterparty: 'ООО Тест Подряд', state: 'active' }])
    assert.deepEqual(Object.keys(states[0]).sort(), ['counterparty', 'date', 'gpr_contract_id', 'number', 'state'], 'других полей договора нет')
    // Сотрудник с охватом другого объекта, без права, подрядчик, неодобренный, заблокированный — этапа не видят; администратор и «все объекты» — видят.
    for (const uid of [P.editB, P.none, P.contractor, P.blocked, P.pending, P.scopedNone, P.unknown]) {
      for (const t of TABLES) assert.equal(count(uid, t), 0, `${t} для ${uid}`)
    }
    assert.equal(count(P.editB, 'gpr_stages', `object_id = ${lit(O.a)}`), 0)
    assert.equal(count(P.editB, 'gpr_rows', `row_key = ${lit(S.key9)}`), 0)
    for (const uid of [P.admin, P.editAll, P.editA, P.editC]) assert.equal(count(uid, 'gpr_stages'), 1)
    assert.equal(asErr(P.editB, statesSql(O.a)).code, 'GP404')

    // Прямое изменение и удаление под токеном при существующих строках: ни одной строки (правил записи нет) — у вошедшего и у администратора.
    for (const uid of [P.editC, P.editAll, P.admin]) {
      for (const stmt of [
        `update public.gpr_rows set end_date = '2030-01-01' returning 1`, `delete from public.gpr_rows returning 1`,
        `update public.gpr_stages set end_date = '2030-01-01' returning 1`, `delete from public.gpr_stages returning 1`,
        `update public.gpr_contracts set contract_number = 'ПОДМЕНА' returning 1`, `delete from public.gpr_contracts returning 1`,
        `update public.gpr_revisions set status = 'archived' returning 1`, `delete from public.gpr_revisions returning 1`,
        `update public.gpr_revision_sheets set page = 1 returning 1`, `delete from public.gpr_revision_sheets returning 1`,
      ]) assert.equal(probe(uid, stmt), '', stmt)
    }
    assert.deepEqual(TABLES.map((t) => Number(internal(`select count(*) from public.${t} where object_id = ${lit(O.a)}`))), [1, 5, 265, 1, 1])
    assert.equal(internal(`select count(*) from public.gpr_rows where object_id = ${lit(O.a)} and end_date = '2030-01-01'`), '0')
    assert.equal(internal(`select contract_number from public.gpr_contracts where id = ${lit(S.gc1)}`), 'ДЕМО-01')
    assert.equal(internal(`select status from public.gpr_revisions where id = ${lit(S.rev1)}`), 'active')
    // Повторный импорт того же набора: 265 строк, одна редакция, created: false; ДС и основание не нужны; отличия в листах не считаются.
    const again = asJson(P.editA, importSql(O.a, S.rev1, protoSource({ title: 'Другое название' }), FIX.map((r) => ({ ...r, sheet: 1, md_text: 'иной текст' }))))
    assert.deepEqual([again.created, again.revision_id, again.revision_no, again.rows, again.matched, again.added, again.removed, again.changed, again.missing_stages],
      [false, S.rev1, 1, 265, 265, 0, 0, 0, []])
    // Даже при устаревших «этапах»: отпечаток сверяется раньше основания и этапов.
    assert.equal(asJson(P.editA, importSql(O.a, S.rev1, protoSource(), FIX, { seen: { count: 99, changed_at: null } })).created, false)
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.a)}`), '1')
    assert.equal(internal(`select count(*) from public.gpr_rows where object_id = ${lit(O.a)}`), '265')
    assert.equal(internal(`select count(*) from public.gpr_revision_sheets where object_id = ${lit(O.a)}`), '5')
    // Другой набор без основания — «нужно основание ДС» (после сверки отпечатка).
    const edited = clone(FIX)
    edited[10].end = addDays(edited[10].end, 3)
    assert.deepEqual(pick(asErr(P.editA, importSql(O.a, S.rev1, protoSource(), edited))), { code: 'GP409', message: 'basis_required' })
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.a)}`), '1')
  })

  it('состав и сведения графика: от 1 до 5000 строк, дубли, родители и циклы, даты, длины, первый график — ключи r<число>-… из файла и p_map — отказ', () => {
    const ok = (n, extra = {}) => ({ source_id: `z${n}`, parent_source_id: null, sort_no: n, pos_no: String(n), code: `0${n}`, work_type: 'СМР', name: `Работа ${n}`, start: '2027-01-01', end: '2027-02-01', ...extra })
    const bad = (rows, hint, source = protoSource()) => {
      const e = asErr(P.editA, importSql(O.d, null, source, rows))
      assert.deepEqual([e.code, e.message], ['GP422', 'invalid'], hint)
      assert.match(e.hint || '', new RegExp(hint), hint)
    }
    bad([], 'rows_count')
    bad(Array.from({ length: 5001 }, (_, i) => ok(i + 1)), 'rows_count')
    bad([ok(1), ok(2, { source_id: 'z1' })], 'source_id_duplicate')
    bad([ok(1), ok(2, { sort_no: 1 })], 'sort_no_duplicate')
    bad([ok(1, { parent_source_id: 'нет' })], 'parent_unknown')
    bad([ok(1, { parent_source_id: 'z1' })], 'parent_unknown')
    bad([ok(1, { parent_source_id: 'z2' }), ok(2, { parent_source_id: 'z1' })], 'parent_cycle')
    bad([ok(1), ok(2, { parent_source_id: 'z3' }), ok(3, { parent_source_id: 'z4' }), ok(4, { parent_source_id: 'z2' })], 'parent_cycle')
    bad([ok(1, { start: '2027-02-30' })], 'start:1')
    bad([ok(1, { end: '27.02.2027' })], 'end:1')
    bad([ok(1, { start: '1999-12-31' })], 'start:1')
    bad([ok(1, { name: '' })], 'name:1')
    bad([ok(1), ok(2, { name: 'я'.repeat(1001) })], 'name:2')
    bad([ok(1, { code: 'к'.repeat(101) })], 'code:1')
    bad([ok(1, { source_id: 'с пробелом' })], 'source_id:1')
    bad([ok(1, { sort_no: 'a' })], 'sort_no:1')
    bad([ok(1, { sheet: 0 })], 'sheet:1')
    bad([ok(1, { name_clarified: 'да' })], 'name_clarified:1')
    bad(['не объект'], 'row:1')
    bad([ok(1)], 'format', { title: 'без формата' })
    bad([ok(1)], 'sheet_mode', protoSource({ sheet_mode: 'странный' }))
    bad([ok(1)], 'first_page', protoSource({ sheet_mode: 'offset' }))
    bad([ok(1)], 'sheets_page_duplicate', protoSource({ sheets: [{ page: 1, s3_document_id: newId('x') }, { page: 1, s3_document_id: newId('x') }] }))
    bad([ok(1)], 'milestones', protoSource({ milestones: [{ no: '1', label: 'x', date: '2027-13-01' }] }))
    bad([ok(1)], 'source_lines', protoSource({ source_lines: { 1: 5 } }))
    // Ключи вида r<число>-… принадлежат порталу; сопоставление без графика — отказ.
    bad([ok(1, { source_id: 'r2-5' })], 'reserved_key')
    const withMap = asErr(P.editA, importSql(O.d, null, protoSource(), [ok(1)], { map: { z1: 'z1' } }))
    assert.deepEqual([withMap.code, withMap.message, withMap.hint.split(' ')[0]], ['GP422', 'invalid', 'map_without_revision'])
    // Чужие id: документ, файл листа, файл другого объекта, документ другого объекта.
    const otherDoc = seed.doc(O.b, 'general_contract', 'ДГП другого объекта', { number: '5', date: '2026-01-01' })
    const otherFile = seed.file('object', O.b, 'чужой лист.pdf')
    const contractFile = seed.file('contract', seed.contract({ objectId: O.d, number: 'Ф-1', counterparty: P.cp }), 'файл договора.pdf')
    for (const [extra, hint] of [[{ source_document_id: otherDoc }, 'source_document'], [{ sheets: [{ page: 1, s3_document_id: otherFile }] }, 'sheet_file'],
      [{ sheets: [{ page: 1, s3_document_id: contractFile }] }, 'sheet_file'], [{ sheets: [{ page: 1, s3_document_id: newId('nofile') }] }, 'sheet_file'],
      [{ source_document_id: newId('nodoc') }, 'source_document']]) {
      const e = asErr(P.editA, importSql(O.d, null, protoSource(extra), [ok(1)]))
      assert.deepEqual([e.code, e.message, e.hint], ['GP422', 'foreign_id', hint], hint)
    }
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.d)}`), '0', 'отказы ничего не записали')
    // Ожидаемая редакция при первом графике должна быть NULL.
    assert.deepEqual(pick(asErr(P.editA, importSql(O.d, newId('rev'), protoSource(), [ok(1)]))), { code: 'GP409', message: 'stale_revision' })
    // Первый график из маленького набора: свои сведения, строка без родителя и с родителем, 1 строка достаточно.
    const small = asJson(P.editA, importSql(O.d, null, protoSource({ basis_label: 'Первоначальное подписание' }), [ok(1), ok(2, { parent_source_id: 'z1' })]))
    assert.deepEqual([small.created, small.rows], [true, 2])
    S.revD1 = small.revision_id
    assert.equal(internal(`select parent_key from public.gpr_rows where revision_id = ${lit(S.revD1)} and row_key = 'z2'`), 'z1')
  })

  it('предел 5000 строк: загрузка и новая редакция со сопоставлением на 5000 строк; вложенность глубже 50 уровней — отказ', () => {
    const objF = seed.object('Тест: ЖК Фокс')
    const big = Array.from({ length: 5000 }, (_, i) => ({ source_id: `s${i + 1}`, parent_source_id: i % 10 === 0 ? null : `s${i - (i % 10) + 1}`, sort_no: i + 1, pos_no: String(i + 1),
      code: `c${i + 1}`, work_type: 'СМР', name: `Работа ${i + 1}`, start: '2027-01-01', end: '2027-02-01', md_text: 'x'.repeat(100) }))
    const chain = (n) => Array.from({ length: n }, (_, i) => ({ source_id: `ch${i + 1}`, parent_source_id: i === 0 ? null : `ch${i}`, sort_no: i + 1, name: `Цепочка ${i + 1}` }))
    assert.equal(asErr(P.editAll, importSql(objF, null, protoSource(), chain(51))).hint, 'parent_cycle')
    assert.equal(asJson(P.editAll, importSql(objF, null, protoSource(), chain(50))).rows, 50, 'глубина 50 допустима')
    const rev0 = revOf(objF)
    asJson(P.admin, deleteSql(objF, rev0))
    // Шлюз обрывает запрос через 30 с (на одной учётке работа в 2,5–3 раза медленнее): каждый вызов отдельно — не дольше 10 с.
    const timed = (name, fn) => { const t0 = Date.now(); const res = fn(); const ms = Date.now() - t0; assert.ok(ms < 10000, `${name}: ${ms} мс`); return res }
    const r1 = timed('загрузка 5000 строк', () => asJson(P.editAll, importSql(objF, null, protoSource(), big)))
    assert.deepEqual([r1.created, r1.rows, r1.added], [true, 5000, 5000])
    const ds = seed.doc(objF, 'additional_agreement', 'Дополнительное соглашение', { number: '1', date: '2027-03-01' })
    const next = big.map((r) => ({ ...r, source_id: `n${r.source_id}`, parent_source_id: r.parent_source_id && `n${r.parent_source_id}` }))
    next[7].end = '2027-03-01'
    const map = Object.fromEntries(big.map((r) => [`n${r.source_id}`, r.source_id]))
    const r2 = timed('новая редакция на 5000 строк с сопоставлением', () => asJson(P.editAll, importSql(objF, r1.revision_id, protoSource(), next, { map, basis: ds })))
    assert.deepEqual([r2.revision_no, r2.rows, r2.matched, r2.added, r2.removed, r2.changed], [2, 5000, 5000, 0, 0, 1])
    assert.equal(internal(`select count(*) from public.gpr_rows where object_id = ${lit(objF)}`), '10000')
    assert.equal(internal(`select count(distinct row_key) from public.gpr_rows where revision_id = ${lit(r2.revision_id)}`), '5000')
  })

  it('ДС правкой строк: прежняя редакция в архиве, вид пересчитан, этапы и листы на месте; основание — только ДС этого объекта с номером и датой; приложение к ДГП — отказ', () => {
    S.dgp = seed.doc(O.a, 'general_contract', 'Договор генподряда', { number: '77', date: '2026-01-15' })
    S.app = seed.doc(O.a, 'attachment', 'Приложение к ДГП', { number: '3', parent: S.dgp })
    S.ds1 = seed.doc(O.a, 'additional_agreement', 'Дополнительное соглашение', { number: '1', date: '2027-03-01' })
    S.ds1att = seed.doc(O.a, 'attachment', 'Приложение к ДС', { number: '1', parent: S.ds1 })
    S.ds1att2 = seed.doc(O.a, 'attachment', 'Приложение к приложению ДС', { number: '1', parent: S.ds1att }) // второй уровень, как позволяет карточка
    const dsNoNum = seed.doc(O.a, 'additional_agreement', 'ДС без номера', { date: '2027-03-01' })
    const dsNoDate = seed.doc(O.a, 'additional_agreement', 'ДС без даты', { number: '9' })
    const dsOther = seed.doc(O.b, 'additional_agreement', 'ДС другого объекта', { number: '2', date: '2027-03-02' })
    const k = (pos) => FIX[pos - 1].source_id
    const changes = [
      { row_key: k(69), start: '2027-03-01', end: '2027-03-20' }, // был «конфликт» → период: снимает «Требует уточнения»
      { row_key: k(11), start: null, end: null }, // пустая пара ставит «Требует уточнения»
      { row_key: S.key9, start: '2027-01-04', end: '2027-04-22' }, // ДС переносит окончание: отклонение у ДЕМО-01 исчезает
      { row_key: k(12), start: '2027-02-01', end: null }, // одна дата — веха
      { row_key: k(13), start: FIX[12].start, end: FIX[12].end }, // без изменений — отбрасывается
    ]
    const call = (uid, basis, expected = S.rev1, ch = changes) => asErr(uid, reviseSql(O.a, expected, basis, ch))
    assert.deepEqual(pick(call(P.editA, null)), { code: 'GP409', message: 'basis_required' })
    assert.deepEqual(pick(call(P.editA, { document_id: S.app })), { code: 'GP422', message: 'basis_not_ds' }, 'приложение к ДГП в роли ДС')
    assert.deepEqual(pick(call(P.editA, S.dgp)), { code: 'GP422', message: 'basis_not_ds' }, 'ДГП в роли ДС, id строкой')
    const app2 = seed.doc(O.a, 'attachment', 'Приложение к приложению ДГП', { number: '2', parent: S.app })
    assert.deepEqual(pick(call(P.editA, { document_id: app2 })), { code: 'GP422', message: 'basis_not_ds' }, 'приложение второго уровня к ДГП')
    const deep = [seed.doc(O.a, 'additional_agreement', 'Дополнительное соглашение', { number: '8', date: '2027-03-08' })]
    for (let i = 1; i <= 4; i++) deep.push(seed.doc(O.a, 'attachment', `Приложение глубины ${i}`, { number: String(i), parent: deep[i - 1] }))
    assert.deepEqual(pick(call(P.editA, { document_id: deep[4] })), { code: 'GP422', message: 'basis_not_ds' }, 'до ДС больше трёх шагов')
    const orphan = seed.doc(O.a, 'attachment', 'Приложение к ДС другого объекта', { number: '5', parent: dsOther })
    assert.deepEqual(pick(call(P.editA, { document_id: orphan })), { code: 'GP422', message: 'basis_not_ds' }, 'родитель — документ другого объекта')
    assert.deepEqual(pick(call(P.editA, { document_id: dsNoNum })), { code: 'GP422', message: 'basis_incomplete' })
    // Основание принято (до ДС один, два и три шага) — отказ уже по составу правок, а не по основанию.
    const dupChanges = [{ row_key: k(2), start: '2027-01-01', end: '2027-01-02' }, { row_key: k(2), start: '2027-01-03', end: '2027-01-04' }]
    for (const i of [0, 1, 2, 3]) {
      const e = call(P.editA, { document_id: deep[i] }, S.rev1, dupChanges)
      assert.deepEqual([e.code, e.message, e.hint], ['GP422', 'invalid', 'changes_duplicate'], `глубина ${i}`)
    }
    assert.deepEqual(pick(call(P.editA, { document_id: dsNoDate })), { code: 'GP422', message: 'basis_incomplete' })
    assert.deepEqual(pick(call(P.editA, { document_id: dsOther })), { code: 'GP422', message: 'foreign_id' }, 'ДС другого объекта')
    assert.deepEqual(pick(call(P.editA, { document_id: newId('nodoc') })), { code: 'GP422', message: 'foreign_id' })
    assert.deepEqual(pick(call(P.editA, { document_id: 'не uuid' })), { code: 'GP422', message: 'invalid' })
    assert.deepEqual(pick(call(P.editA, 42)), { code: 'GP422', message: 'invalid' })
    assert.deepEqual(pick(call(P.editA, { document_id: S.ds1 }, null)), { code: 'GP409', message: 'stale_revision' })
    assert.deepEqual(pick(call(P.editA, { document_id: S.ds1 }, newId('rev'))), { code: 'GP409', message: 'stale_revision' })
    for (const [ch, hint] of [[[], 'changes_count'], [[{ row_key: 'нет такой', start: '2027-01-01', end: '2027-01-02' }], 'changes_row'],
      [[{ row_key: k(2), start: '2027-01-01', end: '2027-01-02' }, { row_key: k(2), start: '2027-01-03', end: '2027-01-04' }], 'changes_duplicate'],
      [[{ row_key: k(2), start: '2027-01-01' }], 'changes:1'], [[{ row_key: k(2), start: '2027-02-30', end: null }], 'changes.start'],
      [[{ row_key: k(13), start: FIX[12].start, end: FIX[12].end }], 'no_changes']]) {
      const e = call(P.editA, { document_id: S.ds1 }, S.rev1, ch)
      assert.deepEqual([e.code, e.message], ['GP422', 'invalid'], hint)
      assert.match(e.hint, new RegExp(hint), hint)
    }
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.a)}`), '1', 'отказы ничего не записали')

    const r2 = asJson(P.editA, reviseSql(O.a, S.rev1, { document_id: S.ds1 }, changes))
    S.rev2 = r2.revision_id
    assert.deepEqual([r2.created, r2.revision_no, r2.rows, r2.changed], [true, 2, 265, 4])
    assert.equal(revOf(O.a), S.rev2)
    assert.equal(internal(`select status from public.gpr_revisions where id = ${lit(S.rev1)}`), 'archived')
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.a)} and status = 'active'`), '1')
    const rev = internalJson(`select to_jsonb(r) from public.gpr_revisions r where id = ${lit(S.rev2)}`)
    assert.deepEqual([rev.basis_label, rev.basis_document_id, rev.basis_number, rev.basis_date, rev.replaced_revision_id, rev.format, rev.title, rev.row_count, rev.created_by_name],
      ['ДС № 1 от 01.03.2027', S.ds1, '1', '2027-03-01', S.rev1, 'prototype', 'Приложение № 3 к ДГП № 77 от 15.01.2026', 265, 'Правкин П. П.'])
    assert.deepEqual(rev.milestones, internalJson(`select milestones from public.gpr_revisions where id = ${lit(S.rev1)}`), 'контрольные сроки перенесены')
    assert.notEqual(rev.fingerprint, internal(`select fingerprint from public.gpr_revisions where id = ${lit(S.rev1)}`))
    assert.equal(internal(`select osp_private.gpr_revision_fingerprint(${lit(S.rev2)})`), rev.fingerprint)
    const rows = keyBy(rowsOf(S.rev2), (r) => r.row_key)
    assert.deepEqual([rows[k(69)].kind, rows[k(69)].start_date, rows[k(69)].end_date], ['period', '2027-03-01', '2027-03-20'])
    assert.deepEqual([rows[k(11)].kind, rows[k(11)].start_date, rows[k(11)].end_date], ['undated', null, null])
    assert.deepEqual([rows[S.key9].kind, rows[S.key9].end_date], ['period', '2027-04-22'])
    assert.deepEqual([rows[k(12)].kind, rows[k(12)].start_date, rows[k(12)].end_date], ['milestone', '2027-02-01', null])
    const changed = Object.values(rows).filter((r) => r.changed_revision_id === S.rev2).map((r) => r.row_key).sort()
    assert.deepEqual(changed, [k(69), k(11), S.key9, k(12)].sort(), 'ДС записан только у изменённых строк')
    assert.ok(Object.values(rows).every((r) => r.sheet_revision_id === S.rev1), 'лист остаётся прежним (подписанное приложение)')
    assert.deepEqual([rows[k(69)].sheet, rows[k(69)].md_line, rows[k(69)].md_text], [FIX[68].sheet, FIX[68].md_line, FIX[68].md_text])
    assert.deepEqual(rev.changes.map((c) => [c.kind, c.row_key]), [[ 'dates', k(11)], ['dates', k(12)], ['dates', S.key9], ['dates', k(69)]].sort((a, b) => FIX.findIndex((r) => r.source_id === a[1]) - FIX.findIndex((r) => r.source_id === b[1])))
    const ch69 = rev.changes.find((c) => c.row_key === k(69))
    assert.deepEqual([ch69.was, ch69.now], [{ start: '2027-05-20', end: '2027-05-10' }, { start: '2027-03-01', end: '2027-03-20' }])
    // Этап ДЕМО-01 на месте, строка прежняя; отклонение теперь 0.
    assert.equal(internal(`select row_key from public.gpr_stages where gpr_contract_id = ${lit(S.gc1)}`), S.key9)
    assert.equal(count(P.viewA, 'gpr_revisions', `object_id = ${lit(O.a)}`), 2, 'прежняя редакция — в истории')
    assert.equal(count(P.viewA, 'gpr_revisions', `object_id = ${lit(O.a)} and status = 'archived'`), 1)
    assert.equal(count(P.viewA, 'gpr_rows', `object_id = ${lit(O.a)}`), 530)
    assert.equal(probe(P.viewA, `select s.end_date - r.end_date from public.gpr_stages s join public.gpr_rows r on r.row_key = s.row_key and r.revision_id = ${lit(S.rev2)}`).split('\n').at(-1), '0')

    // Второй ДС — приложение второго уровня к ДС принимается; основанием записывается сам ДС; changed_revision_id прежних правок сохраняется.
    const r3 = asJson(P.editA, reviseSql(O.a, S.rev2, { document_id: S.ds1att2 }, [{ row_key: k(5), start: '2027-02-01', end: '2027-02-15' }]))
    S.rev3 = r3.revision_id
    assert.deepEqual([r3.revision_no, r3.changed], [3, 1])
    assert.equal(internal(`select basis_document_id from public.gpr_revisions where id = ${lit(S.rev3)}`), S.ds1, 'вместо приложения записан сам ДС')
    const rows3 = keyBy(rowsOf(S.rev3), (r) => r.row_key)
    assert.equal(rows3[k(69)].changed_revision_id, S.rev2, 'прежняя правка сохраняет свою редакцию')
    assert.equal(rows3[k(5)].changed_revision_id, S.rev3)
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.a)}`), '3')
    // Редакция 2 устарела: тот же ожидаемый id — отказ.
    assert.deepEqual(pick(asErr(P.editA, reviseSql(O.a, S.rev2, { document_id: S.ds1 }, changes))), { code: 'GP409', message: 'stale_revision' })
    assert.deepEqual(pick(asErr(P.editA, reviseSql(O.d, S.rev3, { document_id: S.ds1 }, changes))), { code: 'GP409', message: 'stale_revision' }, 'редакция другого объекта не подойдёт')
  })

  it('ДС новым файлом: сопоставление p_map, новые ключи r<N>-…, этапы на месте, MD — листы и строки MD из файла, уточнённое наименование сохраняется, ошибки сопоставления и «этапы изменены»', () => {
    S.ds2 = seed.doc(O.a, 'additional_agreement', 'Дополнительное соглашение', { number: '2', date: '2027-04-01' })
    const stored = rowsOf(S.rev3)
    const idOf = (r) => `b-${r.md_line + 7}` // «вставили строку в начало MD»: у всех строк другой source_id
    const fileRows = fileOf(S.rev3, { idOf })
    // Файл MD: новая строка в начале, у позиции 17 (уточнённой) — исходный текст распознавания, другие листы и строки MD, правка сроков, убрана позиция 100, добавлена строка с тем же кодом.
    let file = fileRows.map((r) => ({ ...r, sheet: (r.sheet ?? 0) + 1, md_line: r.md_line + 7, md_text: `${r.md_text} (новая редакция)`, sort_no: r.sort_no + 1, name_clarified: false }))
    file[16] = { ...file[16], name: 'Устройство крошштейнов фасада' } // позиция 17
    file[19] = { ...file[19], name: 'Новое наименование работы 20' }
    file[29] = { ...file[29], start: '2027-06-01', end: '2027-06-30' }
    const removed = file[99]
    file = file.filter((r) => r !== removed)
    const dup = file.find((r) => r.code === '09.01.01')
    file.push({ source_id: 'b-new-1', parent_source_id: null, sort_no: 999, pos_no: '999', code: dup.code, work_type: 'СМР', name: 'Новая работа с повторяющимся кодом', start: '2027-07-01', end: '2027-07-31',
      sheet: 143, md_line: 5000, md_text: '| 999 | новая |', name_clarified: false })
    file.unshift({ source_id: 'b-first', parent_source_id: null, sort_no: 0, pos_no: '0', code: '00', work_type: 'СМР', name: 'Новый раздел в начале файла', start: '2027-01-02', end: '2027-01-30',
      sheet: 139, md_line: 4000, md_text: '| 0 | новый раздел |', name_clarified: false })
    file.forEach((r, i) => { r.sort_no = i + 1 })
    const toSid = new Map(stored.map((r) => [r.row_key, idOf(r)]))
    const map = Object.fromEntries(stored.filter((r) => r.row_key !== removed.source_id.replace(/^b-/, 'x') && file.some((f) => f.source_id === idOf(r))).map((r) => [idOf(r), r.row_key]))
    const goneKey = stored.find((r) => idOf(r) === removed.source_id).row_key
    const src = protoSource({ format: 'md', source_document_id: S.ds2, sheet_mode: 'offset', first_page: 5, milestones: [], source_lines: {} })
    const seen = seenOf(O.a)
    const call = (patch = {}) => {
      const o = { expected: S.rev3, source: src, rows: file, map, basis: { document_id: S.ds2 }, seen: msOf(seen), ...patch }
      return importSql(O.a, o.expected, o.source, o.rows, { map: o.map, basis: o.basis, seen: o.seen })
    }
    // Ошибки сопоставления и основания.
    const bad = (patch, code, message, hint) => { const e = asErr(P.editA, call(patch)); assert.deepEqual([e.code, e.message], [code, message], hint); if (hint) assert.match(e.hint, new RegExp(hint), hint) }
    bad({ basis: null }, 'GP409', 'basis_required')
    bad({ basis: { document_id: S.app } }, 'GP422', 'basis_not_ds')
    bad({ expected: S.rev2 }, 'GP409', 'stale_revision')
    bad({ map: { ...map, 'b-first': 'нет такого ключа' } }, 'GP422', 'invalid', 'map_key')
    bad({ map: { ...map, 'нет-в-файле': stored[0].row_key } }, 'GP422', 'invalid', 'map_source')
    const some = Object.keys(map)
    bad({ map: { ...map, 'b-first': map[some[0]] } }, 'GP422', 'invalid', 'map_duplicate')
    bad({ map: { ...map, [some[1]]: 5 } }, 'GP422', 'invalid', 'map_value')
    bad({ map: [] }, 'GP422', 'invalid', 'map')
    bad({ seen: { count: 0, changed_at: seen.changed_at } }, 'GP409', 'stages_changed')
    bad({ seen: { count: seen.count, changed_at: '2020-01-01T00:00:00Z' } }, 'GP409', 'stages_changed')
    bad({ seen: { count: seen.count, changed_at: null } }, 'GP409', 'stages_changed')
    bad({ seen: null }, 'GP422', 'invalid', 'stages_seen')
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.a)}`), '3', 'отказы ничего не записали')

    const r4 = asJson(P.editA, call())
    S.rev4 = r4.revision_id
    assert.deepEqual([r4.created, r4.revision_no, r4.rows, r4.matched, r4.added, r4.removed, r4.missing_stages], [true, 4, file.length, Object.keys(map).length, 2, 1, []])
    assert.equal(r4.changed, 2, 'изменены сроки одной строки и наименование другой; сохранённое уточнённое наименование не изменение')
    assert.equal(internal(`select status from public.gpr_revisions where id = ${lit(S.rev3)}`), 'archived')
    const rev = internalJson(`select to_jsonb(r) from public.gpr_revisions r where id = ${lit(S.rev4)}`)
    assert.deepEqual([rev.basis_label, rev.basis_document_id, rev.format, rev.source_document_id, rev.sheet_mode, rev.first_page, rev.replaced_revision_id],
      ['ДС № 2 от 01.04.2027', S.ds2, 'md', S.ds2, 'offset', 5, S.rev3])
    assert.equal(rev.source_label, 'Дополнительное соглашение № 2 от 01.04.2027', 'слепок подписи документа-источника')
    assert.equal(rev.milestones.length, 2, 'контрольные сроки перенесены, если в файле их нет')
    assert.equal(Object.keys(rev.source_lines).length, 2, 'строки MD перенесены')
    assert.equal(internal(`select osp_private.gpr_revision_fingerprint(${lit(S.rev4)})`), rev.fingerprint)
    assert.notEqual(rev.source_fingerprint, rev.fingerprint, 'сохранено уточнённое наименование: отпечаток файла иной')
    const rows = rowsOf(S.rev4)
    const byKey = keyBy(rows, (r) => r.row_key)
    // Сопоставленные строки сохранили ключи; новые — r4-<порядок>, не совпадают ни с прежними, ни между собой.
    const storedKeys = new Set(stored.map((r) => r.row_key))
    const fresh = rows.filter((r) => !storedKeys.has(r.row_key))
    assert.deepEqual(fresh.map((r) => r.row_key).sort(), fresh.map((r) => `r4-${r.sort_no}`).sort())
    assert.equal(fresh.length, 2)
    assert.ok(fresh.every((r) => !storedKeys.has(r.row_key) && /^r4-\d+$/.test(r.row_key)))
    assert.equal(new Set(rows.map((r) => r.row_key)).size, rows.length)
    assert.equal(byKey[goneKey], undefined, 'убранная строка пропала')
    assert.equal(byKey[S.key9].parent_key, stored.find((r) => r.row_key === S.key9).parent_key, 'родитель — по сопоставлению')
    // Одинаковые коды не склеились: прежние соседние строки с кодом 09.01.01 — свои ключи, свои наименования.
    const dups = stored.filter((r) => r.code === '09.01.01')
    assert.equal(dups.length, 3, 'три строки с одним кодом: естественная и две соседние')
    for (const d of dups) assert.equal(byKey[d.row_key]?.name, d.name)
    assert.equal(rows.filter((r) => r.code === '09.01.01').length, 4, 'три прежние и новая с тем же кодом — все отдельно')
    // MD: лист, строка MD и текст — из нового файла; sheet_revision_id — новая редакция.
    const sample = file.find((r) => r.source_id === idOf(stored[40]))
    assert.deepEqual([byKey[stored[40].row_key].sheet, byKey[stored[40].row_key].md_line, byKey[stored[40].row_key].md_text, byKey[stored[40].row_key].sheet_revision_id],
      [sample.sheet, sample.md_line, sample.md_text, S.rev4])
    assert.ok(rows.every((r) => r.sheet_revision_id === S.rev4))
    // Уточнённое наименование сохраняется (позиция 17); обычное изменение имени — принимается; перечень изменений это показывает.
    const clar = stored.find((r) => r.name_clarified)
    assert.deepEqual([byKey[clar.row_key].name, byKey[clar.row_key].name_clarified], [clar.name, true])
    const renamed = stored[19]
    assert.equal(byKey[renamed.row_key].name, 'Новое наименование работы 20')
    const kept = rev.changes.find((c) => c.row_key === clar.row_key)
    assert.deepEqual([kept.kind, kept.kept, kept.now.name, kept.file.name], ['name', true, clar.name, 'Устройство крошштейнов фасада'])
    assert.equal(rev.changes.find((c) => c.row_key === renamed.row_key && c.kind === 'name').kept, false)
    // Сроки: строка 30 изменила даты — её редакция ДС новая; остальные — как были.
    assert.equal(byKey[stored[29].row_key].changed_revision_id, S.rev4)
    assert.equal(byKey[stored[28].row_key].changed_revision_id, stored[28].changed_revision_id)
    assert.deepEqual(rev.changes.filter((c) => c.kind === 'added').map((c) => c.name).sort(), ['Новая работа с повторяющимся кодом', 'Новый раздел в начале файла'])
    assert.deepEqual(rev.changes.filter((c) => c.kind === 'removed').map((c) => c.row_key), [goneKey])
    // Этап ДЕМО-01 остался на своей строке.
    assert.equal(internal(`select row_key from public.gpr_stages where gpr_contract_id = ${lit(S.gc1)}`), S.key9)
    assert.ok(byKey[S.key9])
    // Тот же MD повторно — «Изменений нет» (по отпечатку файла); ДС и этапы не нужны.
    const sameMd = asJson(P.editA, call({ expected: S.rev4, basis: null, seen: null }))
    assert.deepEqual([sameMd.created, sameMd.revision_id], [false, S.rev4])
    // Набор, как он записан (выгрузка Excel без правок), — тоже «Изменений нет» (по отпечатку записанных строк).
    const rev4rows = fileOf(S.rev4)
    assert.equal(asJson(P.editA, importSql(O.a, S.rev4, protoSource({ format: 'md' }), rev4rows)).created, false)
  })

  it('прототип с листами в новой редакции и Excel с паспортом: листы прежние, у новых строк листа нет; старая выгрузка и чужой паспорт — отказ; пропавшая строка с этапом — в ответе', () => {
    // 5. Прототип/HTML: листы — файлы новой редакции; номер листа из файла.
    S.ds3 = seed.doc(O.a, 'additional_agreement', 'Дополнительное соглашение', { number: '3', date: '2027-05-01' })
    const ds3att = seed.doc(O.a, 'attachment', 'Приложение к ДС № 3', { number: '3', parent: S.ds3 })
    const sheets5 = [139, 140].map((page) => ({ page, s3_document_id: seed.file('object', O.a, `лист-ред5-${page}.pdf`, 'gpr_sheet') }))
    const f5 = fileOf(S.rev4).map((r) => ({ ...r, sheet: 139 }))
    f5[7] = { ...f5[7], end: addDays(f5[7].end, 5) }
    const map5 = Object.fromEntries(rowsOf(S.rev4).map((r) => [r.row_key, r.row_key]))
    const seen = seenOf(O.a)
    const r5 = asJson(P.editA, importSql(O.a, S.rev4, protoSource({ sheets: sheets5, milestones: [{ no: '3.2.1', label: 'Новое начало', date: '2027-02-01' }], source_lines: { 4854: 'Новое примечание' } }), f5,
      { map: map5, basis: ds3att, seen: msOf(seen) }))
    S.rev5 = r5.revision_id
    assert.equal(internal(`select basis_document_id from public.gpr_revisions where id = ${lit(S.rev5)}`), S.ds3, 'приложение к ДС в роли основания: записан сам ДС')
    assert.deepEqual([r5.revision_no, r5.matched, r5.added, r5.removed, r5.changed], [5, f5.length, 0, 0, 1])
    assert.equal(internal(`select count(*) from public.gpr_revision_sheets where revision_id = ${lit(S.rev5)} and file_name like 'лист-ред5-%'`), '2')
    assert.equal(internal(`select count(*) from public.gpr_revision_sheets where revision_id = ${lit(S.rev1)}`), '5', 'листы прежней редакции на месте')
    assert.equal(internal(`select count(*) from public.gpr_rows where revision_id = ${lit(S.rev5)} and sheet_revision_id = ${lit(S.rev5)} and sheet = 139`), String(f5.length))
    assert.deepEqual(internalJson(`select jsonb_build_array(jsonb_array_length(milestones), source_lines) from public.gpr_revisions where id = ${lit(S.rev5)}`),
      [1, { 4854: 'Новое примечание' }], 'контрольные сроки и строки MD из нового файла заменяют прежние')

    // 6. Excel с паспортом.
    S.ds4 = seed.doc(O.a, 'additional_agreement', 'Дополнительное соглашение', { number: '4', date: '2027-06-01' })
    const prior = keyBy(rowsOf(S.rev5), (r) => r.row_key)
    const x = fileOf(S.rev5).map((r) => ({ ...r, sheet: 777, md_line: 999999, md_text: 'из Excel не берётся' }))
    const gone = x.splice(x.findIndex((r) => r.source_id === S.key9), 1)[0] // убираем 02.04 — на нём этап ДЕМО-01
    x[3] = { ...x[3], end: addDays(x[3].end, 9) }
    x.push({ source_id: 'xl-1', parent_source_id: null, sort_no: 9999, pos_no: '', code: '', work_type: '', name: 'Работа, добавленная в Excel', start: '2027-08-01', end: '2027-08-15',
      sheet: 888, md_line: 1, md_text: 'нет', name_clarified: true })
    x.forEach((r, i) => { r.sort_no = i + 1 })
    const mapX = Object.fromEntries(x.filter((r) => prior[r.source_id]).map((r) => [r.source_id, r.source_id]))
    const passport = { object_id: O.a, revision_id: S.rev5, fingerprint: 'любой' }
    const xs = (extra = {}) => ({ format: 'xlsx', title: 'Приложение № 3 к ДГП', passport, ...extra })
    const seenX = msOf(seenOf(O.a))
    const xcall = (o = {}) => importSql(O.a, o.expected ?? S.rev5, o.source ?? xs(), o.rows ?? x, { map: o.map ?? mapX, basis: o.basis ?? S.ds4, seen: seenX })
    assert.deepEqual(pick(asErr(P.editA, xcall({ source: xs({ passport: { ...passport, revision_id: S.rev4 } }) }))), { code: 'GP409', message: 'stale_export' }, 'выгрузка старой редакции')
    assert.deepEqual(pick(asErr(P.editA, xcall({ source: xs({ passport: { ...passport, revision_id: newId('rev') } }) }))), { code: 'GP409', message: 'stale_export' })
    // Старая выгрузка — «Выгрузка устарела» при любой ожидаемой редакции: паспорт сверяется раньше неё.
    for (const expected of [S.rev4, S.rev5, null, newId('rev')]) {
      assert.deepEqual(pick(asErr(P.editA, xcall({ expected, source: xs({ passport: { ...passport, revision_id: S.rev4 } }) }))), { code: 'GP409', message: 'stale_export' }, `ожидаемая ${expected}`)
    }
    assert.deepEqual(pick(asErr(P.editA, xcall({ source: xs({ passport: { ...passport, object_id: O.b } }) }))), { code: 'GP422', message: 'invalid' }, 'паспорт другого объекта')
    assert.deepEqual(pick(asErr(P.editA, xcall({ expected: S.rev4 }))), { code: 'GP409', message: 'stale_revision' })
    const r6 = asJson(P.editA, xcall())
    S.rev6 = r6.revision_id
    assert.deepEqual([r6.revision_no, r6.rows, r6.matched, r6.added, r6.removed], [6, x.length, x.length - 1, 1, 1])
    assert.equal(r6.missing_stages.length, 1)
    const ms = r6.missing_stages[0]
    assert.deepEqual([ms.gpr_contract_id, ms.contract_number, ms.stage_name, ms.row_key, ms.prev.code, ms.prev.pos_no], [S.gc1, 'ДЕМО-01', 'Демонтаж ограждения (ДЕМО-01)', S.key9, '02.04', prior[S.key9].pos_no])
    assert.equal(internal(`select count(*) from public.gpr_stages where gpr_contract_id = ${lit(S.gc1)} and row_key = ${lit(S.key9)}`), '1', 'этап остаётся, пока его не перепривяжут')
    assert.equal(internal(`select count(*) from public.gpr_rows where revision_id = ${lit(S.rev6)} and row_key = ${lit(S.key9)}`), '0')
    const rows6 = keyBy(rowsOf(S.rev6), (r) => r.row_key)
    const sample = prior[x[10].source_id]
    assert.deepEqual([rows6[sample.row_key].sheet, rows6[sample.row_key].md_line, rows6[sample.row_key].md_text, rows6[sample.row_key].sheet_revision_id],
      [sample.sheet, sample.md_line, sample.md_text, S.rev5], 'Excel: лист, строка MD, текст и редакция листа — из прежней строки')
    const fresh = Object.values(rows6).find((r) => r.source_id === 'xl-1')
    assert.deepEqual([fresh.row_key, fresh.sheet, fresh.md_line, fresh.md_text, fresh.sheet_revision_id, fresh.name_clarified, fresh.parent_key], [`r6-${fresh.sort_no}`, null, null, null, null, false, null])
    assert.equal(rows6[x[3].source_id].end_date, x[3].end)
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.a)} and status = 'active'`), '1')
    assert.equal(revOf(O.a), S.rev6)
    assert.equal(gone.source_id, S.key9)
  })

  it('договоры: право «Договоры», договор этого объекта / dp / не удалён, один раз; основание — документ или файл этого договора; row_version; этапы', () => {
    const k = (pos) => FIX[pos - 1].source_id
    // Строки действующей редакции: веха, «требует уточнения», обычная.
    const rows = keyBy(rowsOf(S.rev6), (r) => r.row_key)
    const milestoneKey = Object.values(rows).find((r) => r.kind === 'milestone').row_key
    const conflictKey = Object.values(rows).find((r) => r.kind === 'conflict').row_key
    const okKey = rows[k(20)].row_key
    const st = (over = {}) => ({ name: 'Этап', start: '2027-02-01', end: '2027-03-01', row_key: okKey, sort: 1, ...over })
    const cp2 = seed.counterparty('ООО Второй Подряд')
    const D2 = seed.contract({ objectId: O.a, number: 'Т-2', date: '2027-03-05', counterparty: cp2 })
    const Dds = seed.contract({ objectId: O.a, number: 'Т-2/ДС1', counterparty: cp2, recordType: 'ds_extra', parent: D2 })
    const Dother = seed.contract({ objectId: O.b, number: 'Ч-1', counterparty: cp2 })
    const Ddel = seed.contract({ objectId: O.a, number: 'Т-3', counterparty: cp2 })
    internal(`UPDATE public.contracts SET deleted_at = now() WHERE id = ${lit(Ddel)}`)
    S.D2 = D2
    const save = (uid, id, version, contract, stages, obj = O.a) => asErr(uid, saveSql(obj, id, version, contract, stages))
    // Права и выбор договора.
    assert.deepEqual(pick(save(P.editA, null, null, { contract_id: D2 }, [st()])), { code: 'GP403', message: 'contracts_forbidden' }, 'без права «Договоры»')
    assert.deepEqual(pick(save(P.editC, null, null, { contract_id: Dother }, [st()])), { code: 'GP422', message: 'foreign_id' }, 'договор чужого объекта')
    assert.deepEqual(pick(save(P.editC, null, null, { contract_id: newId('ctr') }, [st()])), { code: 'GP422', message: 'foreign_id' })
    assert.deepEqual(pick(save(P.editC, null, null, { contract_id: Dds }, [st()])), { code: 'GP422', message: 'contract_not_dp' })
    assert.deepEqual(pick(save(P.editC, null, null, { contract_id: Ddel }, [st()])), { code: 'GP422', message: 'contract_deleted' })
    assert.deepEqual(pick(save(P.editC, null, null, { contract_id: S.demo }, [st()])), { code: 'GP409', message: 'contract_taken' }, 'ДЕМО-01 уже в графике')
    assert.deepEqual(pick(save(P.editC, null, null, {}, [st()])), { code: 'GP422', message: 'invalid' })
    assert.deepEqual(pick(save(P.editC, null, null, { contract_id: null }, [st()])), { code: 'GP422', message: 'invalid' })
    assert.deepEqual(pick(save(P.editC, null, null, { contract_id: 'не uuid' }, [st()])), { code: 'GP422', message: 'invalid' })
    assert.deepEqual(pick(save(P.editB, null, null, { contract_id: D2 }, [st()])), { code: 'GP404', message: 'not_found' }, 'другой охват')
    assert.deepEqual(pick(save(P.viewA, null, null, { contract_id: D2 }, [st()])), { code: 'GP403', message: 'forbidden' }, 'только просмотр')
    // Этапы: строка должна быть в действующей редакции и не быть вехой; «требует уточнения» привязывать можно; даты и состав.
    for (const [stages, hint] of [[[st({ row_key: milestoneKey })], 'stage_milestone'], [[st({ row_key: 'нет такой' })], 'stage_row'],
      [[st({ row_key: S.key9 })], 'stage_row'], // строка 02.04 в действующей редакции пропала
 [[st({ start: '2027-04-01', end: '2027-03-01' })], 'stages_dates'], [[st({ name: '' })], 'stages'],
      [[st({ start: null })], 'stages'], [[st({ id: newId('stg') })], 'foreign_id|stage']]) {
      const e = save(P.editC, null, null, { contract_id: D2 }, stages)
      assert.ok(['GP422'].includes(e.code), JSON.stringify(e))
      assert.match(`${e.message} ${e.hint}`, new RegExp(hint), hint)
    }
    assert.equal(internal(`select count(*) from public.gpr_contracts where object_id = ${lit(O.a)}`), '1', 'отказы ничего не записали')
    // Новый договор: слепок, этапы (в том числе на строке «требует уточнения»), основание — документ карточки.
    const ok = asJson(P.editC, saveSql(O.a, null, null, { contract_id: D2, basis_document_id: S.app, basis_note: '  заметка  ' },
      [st(), st({ name: 'Этап 2', row_key: conflictKey, sort: 2 })]))
    S.gc2 = ok.id
    assert.deepEqual([ok.row_version, ok.contract_number, ok.contract_date, ok.counterparty_name, ok.stages.length], [1, 'Т-2', '2027-03-05', 'ООО Второй Подряд', 2])
    const g = internalJson(`select to_jsonb(g) from public.gpr_contracts g where id = ${lit(S.gc2)}`)
    assert.deepEqual([g.basis_document_id, g.basis_s3_document_id, g.basis_label, g.basis_note, g.counterparty_id, g.created_by_name, g.object_id],
      [S.app, null, 'Приложение к ДГП № 3', 'заметка', cp2, 'Договоров Д. Д.', O.a])
    // Основание — файл: свой договор, файл объекта; чужой договор того же объекта, чужого объекта, оба сразу — отказ.
    const fObj = seed.file('object', O.a, 'основание.pdf')
    const fD2 = seed.file('contract', D2, 'договор Т-2.pdf')
    const fDemo = seed.file('contract', S.demo, 'договор ДЕМО-01.pdf')
    const fOther = seed.file('object', O.b, 'чужой.pdf')
    const upd = (version, contract, stages = null) => saveSql(O.a, S.gc2, version, contract, stages ?? ok.stages.map((s) => ({ id: s.id, name: s.row_key === okKey ? 'Этап' : 'Этап 2', start: '2027-02-01', end: '2027-03-01', row_key: s.row_key, sort: s.sort })))
    assert.deepEqual(pick(asErr(P.editC, upd(1, { basis_s3_document_id: fDemo }))), { code: 'GP422', message: 'foreign_id' }, 'файл другого договора того же объекта')
    assert.equal(asErr(P.editC, upd(1, { basis_s3_document_id: fDemo })).hint, 'basis_file')
    assert.equal(asErr(P.editC, upd(1, { basis_s3_document_id: fOther })).message, 'foreign_id')
    const dsForeign = seed.doc(O.b, 'additional_agreement', 'Дополнительное соглашение чужого объекта', { number: '1', date: '2027-01-01' })
    assert.equal(asErr(P.editC, upd(1, { basis_document_id: dsForeign })).hint, 'basis_document')
    assert.equal(asErr(P.editC, upd(1, { basis_document_id: S.app, basis_s3_document_id: fObj })).message, 'invalid')
    assert.deepEqual(pick(asErr(P.editC, upd(7, { basis_s3_document_id: fObj }))), { code: 'GP409', message: 'stale_contract' }, 'версия записи устарела')
    assert.deepEqual(pick(asErr(P.editC, upd(null, { basis_s3_document_id: fObj }))), { code: 'GP409', message: 'stale_contract' })
    const v2 = asJson(P.editC, upd(1, { basis_s3_document_id: fD2 }))
    assert.deepEqual([v2.row_version], [2])
    assert.deepEqual(internalJson(`select jsonb_build_array(basis_document_id, basis_s3_document_id, basis_label) from public.gpr_contracts where id = ${lit(S.gc2)}`), [null, fD2, 'Файл договора'])
    // Правка без права «Договоры» — этапы и основание можно, договор не меняют; версия растёт.
    const v3 = asJson(P.editA, upd(2, { basis_s3_document_id: fObj, basis_note: 'правит сотрудник без «Договоров»' }))
    assert.equal(v3.row_version, 3)
    assert.equal(internal(`select basis_label || '|' || contract_number from public.gpr_contracts where id = ${lit(S.gc2)}`), 'основание.pdf|Т-2')
    assert.deepEqual(pick(asErr(P.editA, upd(3, { contract_id: S.demo }))), { code: 'GP403', message: 'contracts_forbidden' }, 'смена договора — право «Договоры»')
    assert.deepEqual(pick(asErr(P.editC, upd(3, { contract_id: S.demo }))), { code: 'GP409', message: 'contract_taken' })
    // Список этапов — полный: пропущенные удаляются, новые добавляются, id чужого договора — отказ.
    const keep = v3.stages.find((s) => s.row_key === okKey)
    const v4 = asJson(P.editC, saveSql(O.a, S.gc2, 3, {}, [{ id: keep.id, name: 'Этап (переименован)', start: '2027-02-02', end: '2027-03-02', row_key: okKey, sort: 5 },
      { name: 'Новый этап', start: '2027-05-01', end: '2027-05-31', row_key: rows[k(30)].row_key, sort: 6 }]))
    assert.equal(v4.stages.length, 2)
    assert.equal(v4.stages.find((s) => s.id === keep.id).sort, 5, 'этап сохранил id')
    assert.equal(internal(`select count(*) from public.gpr_stages where gpr_contract_id = ${lit(S.gc2)} and name = 'Этап 2'`), '0')
    const demoStageId = internal(`select id from public.gpr_stages where gpr_contract_id = ${lit(S.gc1)}`)
    assert.deepEqual(pick(asErr(P.editC, saveSql(O.a, S.gc2, 4, {}, [{ id: demoStageId, name: 'Чужой', start: '2027-01-01', end: '2027-01-02', row_key: okKey }]))),
      { code: 'GP422', message: 'foreign_id' }, 'этап другого договора')
    assert.deepEqual(pick(asErr(P.editAll, saveSql(O.d, S.gc1, 1, {}, []))), { code: 'GP404', message: 'not_found' }, 'запись другого объекта')
    assert.deepEqual(pick(asErr(P.editAll, saveSql(O.b, S.gc1, 1, {}, []))), { code: 'GP409', message: 'no_graph' }, 'у объекта графика нет')
    assert.deepEqual(pick(asErr(P.editC, saveSql(O.a, newId('gc'), 1, {}, []))), { code: 'GP404', message: 'not_found' })
    // Этап ДЕМО-01 остался на пропавшей строке: без изменений — сохраняется как есть, изменённый — отказ.
    const demoStage = internalJson(`select to_jsonb(s) from public.gpr_stages s where gpr_contract_id = ${lit(S.gc1)}`)
    const same = { id: demoStage.id, name: demoStage.name, start: demoStage.start_date, end: demoStage.end_date, row_key: demoStage.row_key, sort: 3 }
    const demoV = Number(internal(`select row_version from public.gpr_contracts where id = ${lit(S.gc1)}`))
    assert.equal(asJson(P.editA, saveSql(O.a, S.gc1, demoV, {}, [same])).stages.length, 1)
    assert.equal(internal(`select row_key from public.gpr_stages where id = ${lit(demoStage.id)}`), S.key9)
    const e = asErr(P.editA, saveSql(O.a, S.gc1, demoV + 1, {}, [{ ...same, end: '2027-04-30' }]))
    assert.deepEqual([e.code, e.message, e.hint.split(' ')[0]], ['GP422', 'invalid', 'stage_row'])
    assert.equal(asJson(P.editA, saveSql(O.a, S.gc1, demoV + 1, {}, [{ ...same, row_key: okKey }])).stages[0].row_key, okKey, 'перепривязка на строку действующей редакции')
    // Слепок ДЕМО-01 жив: договор в реестре активен — номер свежий.
    assert.equal(internal(`select contract_number from public.gpr_contracts where id = ${lit(S.gc1)}`), 'ДЕМО-01')

    // Основание-файл перепроверяется по итоговому договору: при смене договора файл прежнего договора не подходит; у перенесённого на
    // другой объект договора его файл основанием не выбрать (имя файла уходит в подпись, которую видят все с просмотром «Объектов»).
    const mkRec = (number) => {
      const id = seed.contract({ objectId: O.a, number, date: '2027-05-05', counterparty: cp2 })
      return { id, file: seed.file('contract', id, `файл ${number}.pdf`) }
    }
    const cA = mkRec('С-1')
    const cB = mkRec('С-2')
    const recA = asJson(P.editC, saveSql(O.a, null, null, { contract_id: cA.id, basis_s3_document_id: cA.file }, []))
    assert.equal(internal(`select basis_label from public.gpr_contracts where id = ${lit(recA.id)}`), 'Файл договора')
    // Имя файла договора без права «Договоры» не видно: в подписи основания (её читают все с просмотром «Объектов») — нейтральный текст.
    assert.equal(probe(P.viewA, `select basis_label from public.gpr_contracts where id = ${lit(recA.id)}`).split('\n').at(-1), 'Файл договора')
    assert.doesNotMatch(probe(P.viewA, `select to_jsonb(g) from public.gpr_contracts g where id = ${lit(recA.id)}`), /файл С-1|\.pdf/)
    const basisFile = (e) => [e.code, e.message, e.hint]
    // Смена договора, основание не присылали (остался файл прежнего договора) — отказ; явно присланный файл прежнего договора — тоже.
    assert.deepEqual(basisFile(asErr(P.editC, saveSql(O.a, recA.id, 1, { contract_id: cB.id }, []))), ['GP422', 'foreign_id', 'basis_file'])
    assert.deepEqual(basisFile(asErr(P.editC, saveSql(O.a, recA.id, 1, { contract_id: cB.id, basis_s3_document_id: cA.file }, []))), ['GP422', 'foreign_id', 'basis_file'])
    // Тот же файл для новой записи другого договора — отказ (как и раньше).
    assert.deepEqual(basisFile(asErr(P.editC, saveSql(O.a, null, null, { contract_id: cB.id, basis_s3_document_id: cA.file }, []))), ['GP422', 'foreign_id', 'basis_file'])
    assert.equal(internal(`select contract_id || '|' || basis_s3_document_id from public.gpr_contracts where id = ${lit(recA.id)}`), `${cA.id}|${cA.file}`, 'отказы ничего не записали')
    // Основание — документ карточки или файл нового договора: при смене договора проходит.
    const swapped = asJson(P.editC, saveSql(O.a, recA.id, 1, { contract_id: cB.id, basis_document_id: S.app }, []))
    assert.equal(swapped.contract_number, 'С-2')
    assert.deepEqual(internalJson(`select jsonb_build_array(contract_id, basis_document_id, basis_s3_document_id, basis_label) from public.gpr_contracts where id = ${lit(recA.id)}`),
      [cB.id, S.app, null, 'Приложение к ДГП № 3'])
    assert.equal(asJson(P.editC, saveSql(O.a, recA.id, 2, { basis_s3_document_id: cB.file }, [])).row_version, 3)
    assert.equal(internal(`select basis_label from public.gpr_contracts where id = ${lit(recA.id)}`), 'Файл договора')
    // Смена договора с файлом объекта в основании — проходит (файл объекта подходит любому договору).
    const cC = mkRec('С-3')
    assert.equal(asJson(P.editC, saveSql(O.a, recA.id, 3, { contract_id: cC.id, basis_s3_document_id: fObj }, [])).row_version, 4)
    // Договор перенесли на другой объект: его файл основанием не выбрать, файл объекта — можно; этапы правятся без смены договора.
    internal(`UPDATE public.contracts SET object_id = ${lit(O.b)} WHERE id = ${lit(cC.id)}`)
    assert.deepEqual(basisFile(asErr(P.editC, saveSql(O.a, recA.id, 4, { basis_s3_document_id: cC.file }, []))), ['GP422', 'foreign_id', 'basis_file'], 'файл перенесённого договора')
    const movedEdit = asJson(P.editA, saveSql(O.a, recA.id, 4, { basis_note: 'правка этапов перенесённого договора' }, [st({ name: 'Этап перенесённого' })]))
    assert.equal(movedEdit.row_version, 5)
    assert.equal(internal(`select basis_label from public.gpr_contracts where id = ${lit(recA.id)}`), 'основание.pdf', 'слепок основания остался')
    // Прибираем: записи этого сценария не нужны следующим проверкам.
    asJson(P.editA, delContractSql(recA.id, 5))
    assert.equal(internal(`select count(*) from public.gpr_contracts where object_id = ${lit(O.a)}`), '2')
  })

  it('состояния договоров: active — свежие данные, deleted — помечен удалённым, moved — перенесён (слепок, чужие данные не отдаются), missing — удалён из реестра; правка этапов такой записи', () => {
    const cp3 = seed.counterparty('ООО Третий Подряд')
    const mk = (number) => {
      const id = seed.contract({ objectId: O.a, number, date: '2027-04-04', counterparty: cp3 })
      const gc = asJson(P.editC, saveSql(O.a, null, null, { contract_id: id }, []))
      return { id, gc: gc.id, version: gc.row_version }
    }
    const act = mk('А-1')
    const del = mk('Д-1')
    const mov = mk('М-1')
    const mis = mk('П-1')
    internal(`UPDATE public.contracts SET contract_number = 'А-1-ИЗМ' WHERE id = ${lit(act.id)};
      UPDATE public.counterparties SET name = 'ООО Третий Подряд (новое название)' WHERE id = ${lit(cp3)};
      UPDATE public.contracts SET deleted_at = now(), contract_number = 'Д-1-УДАЛЁН' WHERE id = ${lit(del.id)};
      UPDATE public.contracts SET object_id = ${lit(O.b)}, contract_number = 'ЧУЖОЙ-НОМЕР', contract_date = '2030-01-01' WHERE id = ${lit(mov.id)};
      DELETE FROM public.contracts WHERE id = ${lit(mis.id)}`)
    for (const uid of [P.viewA, P.editA, P.editC, P.admin]) {
      const states = keyBy(asJson(uid, statesSql(O.a)), (s) => s.gpr_contract_id)
      assert.deepEqual(states[act.gc], { gpr_contract_id: act.gc, number: 'А-1-ИЗМ', date: '2027-04-04', counterparty: 'ООО Третий Подряд (новое название)', state: 'active' })
      assert.deepEqual(states[del.gc], { gpr_contract_id: del.gc, number: 'Д-1', date: '2027-04-04', counterparty: 'ООО Третий Подряд', state: 'deleted' }, 'слепок, а не данные удалённого')
      assert.deepEqual(states[mov.gc], { gpr_contract_id: mov.gc, number: 'М-1', date: '2027-04-04', counterparty: 'ООО Третий Подряд', state: 'moved' }, 'чужие данные не отдаются')
      assert.deepEqual(states[mis.gc], { gpr_contract_id: mis.gc, number: 'П-1', date: '2027-04-04', counterparty: 'ООО Третий Подряд', state: 'missing' })
      assert.ok(!JSON.stringify(states).includes('ЧУЖОЙ-НОМЕР') && !JSON.stringify(states).includes('2030-01-01'))
    }
    assert.equal(internal(`select contract_id is null from public.gpr_contracts where id = ${lit(mis.gc)}`), 't', 'договор удалили из реестра — ссылка обнулена')
    assert.equal(internal(`select count(*) from public.gpr_contracts where object_id = ${lit(O.a)}`), '6', 'записи остались')
    // Правка этапов записи с удалённым договором — без смены договора; слепок остаётся; версия растёт.
    const rows = keyBy(rowsOf(S.rev6), (r) => r.row_key)
    const okKey = rows[FIX[19].source_id].row_key
    for (const [rec, who] of [[mis, P.editA], [del, P.editC], [mov, P.editA]]) {
      const res = asJson(who, saveSql(O.a, rec.gc, rec.version, { basis_note: 'правка этапов' }, [{ name: 'Этап после удаления договора', start: '2027-06-01', end: '2027-06-30', row_key: okKey, sort: 1 }]))
      assert.equal(res.row_version, rec.version + 1)
      assert.equal(internal(`select contract_number from public.gpr_contracts where id = ${lit(rec.gc)}`), { [mis.gc]: 'П-1', [del.gc]: 'Д-1', [mov.gc]: 'М-1' }[rec.gc], 'слепок остаётся')
      rec.version += 1
    }
    // Договор можно сменить на другой того же объекта — слепок обновляется (запись «missing» оживает).
    const fresh = seed.contract({ objectId: O.a, number: 'П-1-НОВЫЙ', date: '2027-09-09', counterparty: cp3 })
    const re = asJson(P.editC, saveSql(O.a, mis.gc, mis.version, { contract_id: fresh }, []))
    assert.deepEqual([re.contract_id, re.contract_number, re.contract_date, re.counterparty_name], [fresh, 'П-1-НОВЫЙ', '2027-09-09', 'ООО Третий Подряд (новое название)'])
    assert.equal(asJson(P.viewA, statesSql(O.a)).find((s) => s.gpr_contract_id === mis.gc).state, 'active')
    S.recs = { act, del, mov, mis }
  })

  it('удаление договора ГПР: версия, этапы уходят, договор реестра остаётся; чужой охват и без права — отказ', () => {
    const before = internal(`select count(*) from public.gpr_stages where gpr_contract_id = ${lit(S.gc2)}`)
    assert.equal(before, '2')
    const cur = Number(internal(`select row_version from public.gpr_contracts where id = ${lit(S.gc2)}`))
    assert.deepEqual(pick(asErr(P.editC, delContractSql(S.gc2, cur - 1))), { code: 'GP409', message: 'stale_contract' })
    assert.deepEqual(pick(asErr(P.editC, delContractSql(S.gc2, null))), { code: 'GP409', message: 'stale_contract' })
    assert.deepEqual(pick(asErr(P.editB, delContractSql(S.gc2, cur))), { code: 'GP404', message: 'not_found' })
    assert.deepEqual(pick(asErr(P.viewA, delContractSql(S.gc2, cur))), { code: 'GP403', message: 'forbidden' })
    assert.deepEqual(pick(asErr(P.contractor, delContractSql(S.gc2, cur))), { code: 'GP403', message: 'forbidden' })
    const res = asJson(P.editA, delContractSql(S.gc2, cur))
    assert.deepEqual([res.deleted, res.id, res.stages], [true, S.gc2, 2])
    assert.equal(internal(`select count(*) from public.gpr_stages where gpr_contract_id = ${lit(S.gc2)}`), '0')
    assert.equal(internal(`select count(*) from public.contracts where id = ${lit(S.D2)}`), '1', 'договор реестра не тронут')
    assert.deepEqual(pick(asErr(P.editA, delContractSql(S.gc2, cur))), { code: 'GP404', message: 'not_found' })
  })

  it('источник листов: документ удалён из карточки → заменён; нумерация «первая страница = N»; чужой документ и листы — отказ; target_revision_id; запись в перечень изменений', () => {
    // Небольшой график на объекте C: markdown-источник с документом карточки и нумерацией.
    const doc1 = seed.doc(O.c, 'general_contract', 'ДГП объекта C', { number: '10', date: '2026-02-02' })
    const mini = [1, 2, 3].map((n) => ({ source_id: `m${n}`, parent_source_id: n === 1 ? null : 'm1', sort_no: n, pos_no: String(n), code: `0${n}`, work_type: 'СМР', name: `Работа ${n}`,
      start: '2027-01-01', end: '2027-03-01', sheet: 10 + n, md_line: 100 + n, md_text: `| ${n} |` }))
    const r1 = asJson(P.editA, importSql(O.c, null, { format: 'md', title: 'ГПР С', source_document_id: doc1, sheet_mode: 'offset', first_page: 11 }, mini))
    S.revC1 = r1.revision_id
    assert.equal(internal(`select source_label || '|' || sheet_mode || '|' || first_page from public.gpr_revisions where id = ${lit(S.revC1)}`), 'ДГП объекта C № 10 от 02.02.2026|offset|11')
    // Документ удалили из карточки: ссылка обнулена, слепок подписи остался.
    internal(`DELETE FROM public.object_documents WHERE id = ${lit(doc1)}`)
    assert.deepEqual(internalJson(`select jsonb_build_array(source_document_id, source_label) from public.gpr_revisions where id = ${lit(S.revC1)}`), [null, 'ДГП объекта C № 10 от 02.02.2026'])
    // Исправление: другой документ, другая нумерация.
    const doc2 = seed.doc(O.c, 'attachment', 'Приложение C', { number: '1' })
    const sheetFile = seed.file('object', O.c, 'лист-c.pdf', 'gpr_sheet')
    const foreignDoc = seed.doc(O.b, 'general_contract', 'Чужой ДГП', { number: '3' })
    const foreignFile = seed.file('object', O.b, 'чужой лист.pdf')
    const set = (expected, source) => sourceSql(O.c, expected, source)
    assert.deepEqual(pick(asErr(P.editA, set(S.revC1, { source_document_id: foreignDoc }))), { code: 'GP422', message: 'foreign_id' }, 'чужой документ')
    assert.equal(asErr(P.editA, set(S.revC1, { source_document_id: foreignDoc })).hint, 'source_document')
    assert.equal(asErr(P.editA, set(S.revC1, { sheets: [{ page: 11, s3_document_id: foreignFile }] })).hint, 'sheet_file')
    assert.deepEqual(pick(asErr(P.editA, set(newId('rev'), { source_document_id: doc2 }))), { code: 'GP409', message: 'stale_revision' })
    assert.deepEqual(pick(asErr(P.editA, set(S.revC1, { sheet_mode: 'странный' }))), { code: 'GP422', message: 'invalid' })
    assert.deepEqual(pick(asErr(P.editA, set(S.revC1, { target_revision_id: S.rev1 }))), { code: 'GP422', message: 'foreign_id' }, 'редакция другого объекта')
    assert.deepEqual(pick(asErr(P.viewA, set(S.revC1, { source_document_id: doc2 }))), { code: 'GP403', message: 'forbidden' })
    assert.deepEqual(pick(asErr(P.editB, set(S.revC1, { source_document_id: doc2 }))), { code: 'GP404', message: 'not_found' })
    assert.deepEqual(pick(asErr(P.editA, sourceSql(O.c, S.revC1, 'строка'))), { code: 'GP422', message: 'invalid' })
    const ok = asJson(P.editA, set(S.revC1, { source_document_id: doc2, sheet_mode: 'offset', first_page: 139, sheets: [{ page: 139, s3_document_id: sheetFile }] }))
    assert.deepEqual([ok.revision_id, ok.revision_no, ok.rows_affected, ok.changed], [S.revC1, 1, 3, true])
    assert.deepEqual(internalJson(`select jsonb_build_array(source_document_id, source_label, sheet_mode, first_page, row_count) from public.gpr_revisions where id = ${lit(S.revC1)}`),
      [doc2, 'Приложение C № 1', 'offset', 139, 3])
    assert.equal(internal(`select count(*) from public.gpr_revision_sheets where revision_id = ${lit(S.revC1)} and s3_document_id = ${lit(sheetFile)} and page = 139`), '1')
    const ch = internalJson(`select changes from public.gpr_revisions where id = ${lit(S.revC1)}`)
    assert.equal(ch.length, 1)
    assert.deepEqual([ch[0].kind, ch[0].by, ch[0].was.source_document_id, ch[0].now.source_document_id, ch[0].now.first_page, ch[0].now.sheets.length], ['source', 'Правкин П. П.', null, doc2, 139, 1])
    // Тот же вызов повторно — ничего не меняется, в перечень не пишется. Строки и отпечаток не тронуты.
    const fp = internal(`select fingerprint from public.gpr_revisions where id = ${lit(S.revC1)}`)
    const same = asJson(P.editA, set(S.revC1, { source_document_id: doc2, sheet_mode: 'offset', first_page: 139, sheets: [{ page: 139, s3_document_id: sheetFile }] }))
    assert.equal(same.changed, false)
    assert.equal(internalJson(`select jsonb_array_length(changes) from public.gpr_revisions where id = ${lit(S.revC1)}`), 1)
    assert.equal(internal(`select fingerprint from public.gpr_revisions where id = ${lit(S.revC1)}`), fp)
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.c)}`), '1', 'новой редакции нет')
    // Без ключа sheets листы не меняются; sheets: [] — убирает.
    assert.equal(asJson(P.editA, set(S.revC1, { sheet_mode: 'document' })).rows_affected, 3)
    assert.equal(internal(`select count(*) from public.gpr_revision_sheets where revision_id = ${lit(S.revC1)}`), '1')
    assert.equal(internalJson(`select jsonb_build_array(sheet_mode, first_page) from public.gpr_revisions where id = ${lit(S.revC1)}`).join('|'), 'document|')
    assert.equal(asErr(P.editA, set(S.revC1, { sheet_mode: 'offset' })).hint.split(' ')[0], 'first_page', 'для offset нужна первая страница')
    asJson(P.editA, set(S.revC1, { sheets: [] }))
    assert.equal(internal(`select count(*) from public.gpr_revision_sheets where revision_id = ${lit(S.revC1)}`), '0')
    // После ДС правкой строк строки ссылаются на прежнюю редакцию: исправляется она, а не действующая.
    const dsC = seed.doc(O.c, 'additional_agreement', 'ДС C', { number: '1', date: '2027-02-02' })
    const rv = asJson(P.editA, reviseSql(O.c, S.revC1, dsC, [{ row_key: 'm2', start: '2027-02-01', end: '2027-04-01' }]))
    S.revC2 = rv.revision_id
    assert.equal(asJson(P.editA, sourceSql(O.c, S.revC2, { source_document_id: doc2 })).rows_affected, 0, 'у действующей редакции своих строк листов нет')
    const viaTarget = asJson(P.editA, sourceSql(O.c, S.revC2, { target_revision_id: S.revC1, source_document_id: doc2, sheet_mode: 'offset', first_page: 7 }))
    assert.deepEqual([viaTarget.revision_id, viaTarget.rows_affected], [S.revC1, 3])
    assert.equal(internal(`select first_page from public.gpr_revisions where id = ${lit(S.revC1)}`), '7')
    assert.equal(internal(`select first_page is null from public.gpr_revisions where id = ${lit(S.revC2)}`), 't', 'действующая не тронута')
  })

  it('удаление графика: правка «Объектов» — только одна редакция без договоров, иначе администратор; ожидаемая редакция; уходит всё ГПР объекта', () => {
    // Объект C: две редакции — правка «Объектов» не удаляет, администратор — да (одна запись, договора нет).
    assert.deepEqual(pick(asErr(P.editA, deleteSql(O.c, S.revC2))), { code: 'GP403', message: 'admin_only' }, 'две редакции')
    assert.deepEqual(pick(asErr(P.editC, deleteSql(O.c, S.revC2))), { code: 'GP403', message: 'admin_only' })
    assert.deepEqual(pick(asErr(P.admin, deleteSql(O.c, S.revC1))), { code: 'GP409', message: 'stale_revision' })
    assert.deepEqual(pick(asErr(P.viewA, deleteSql(O.c, S.revC2))), { code: 'GP403', message: 'forbidden' })
    assert.deepEqual(pick(asErr(P.editB, deleteSql(O.c, S.revC2))), { code: 'GP404', message: 'not_found' })
    const del = asJson(P.admin, deleteSql(O.c, S.revC2))
    assert.deepEqual([del.deleted, del.revisions, del.rows, del.contracts, del.stages], [true, 2, 6, 0, 0])
    for (const t of TABLES) assert.equal(internal(`select count(*) from public.${t} where object_id = ${lit(O.c)}`), '0', t)
    assert.deepEqual(pick(asErr(P.admin, deleteSql(O.c, S.revC2))), { code: 'GP404', message: 'not_found' }, 'графика уже нет')
    // Первая загрузка Excel: паспорт сверяется с объектом, revision_id удалённой редакции своего объекта — законный.
    const xRows = [{ source_id: 'xl-1', parent_source_id: null, sort_no: 1, pos_no: '1', code: '01', work_type: 'СМР', name: 'Работа из Excel', start: '2027-01-01', end: '2027-02-01' }]
    const xSrc = (passport) => ({ format: 'xlsx', title: 'Приложение из Excel', passport })
    for (const passport of [{ object_id: O.b, revision_id: S.revC2 }, { object_id: O.b, revision_id: null }, { object_id: null, revision_id: S.revC2 }]) {
      const e = asErr(P.editA, importSql(O.c, null, xSrc(passport), xRows))
      assert.deepEqual([e.code, e.message, e.hint.split(' ')[0]], ['GP422', 'invalid', 'passport_object'], JSON.stringify(passport))
    }
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.c)}`), '0', 'чужой паспорт ничего не записал')
    const first = asJson(P.editA, importSql(O.c, null, xSrc({ object_id: O.c, revision_id: S.revC2 }), xRows))
    assert.deepEqual([first.created, first.revision_no, first.rows], [true, 1, 1], 'выгрузка удалённой редакции этого объекта — первая загрузка')
    asJson(P.admin, deleteSql(O.c, first.revision_id))
    // Объект D: одна редакция, договоров нет — удаляет сотрудник с правкой.
    assert.equal(asJson(P.editA, deleteSql(O.d, S.revD1)).deleted, true)
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.d)}`), '0')
    // Одна редакция, но есть договор ГПР — только администратор; после удаления графика уходят и договоры с этапами.
    const mini = [{ source_id: 'q1', parent_source_id: null, sort_no: 1, pos_no: '1', code: '01', work_type: 'СМР', name: 'Работа', start: '2027-01-01', end: '2027-02-01' }]
    const rq = asJson(P.editA, importSql(O.d, null, protoSource(), mini))
    const dctr = seed.contract({ objectId: O.d, number: 'Д-9', counterparty: P.cp })
    const gc = asJson(P.editC, saveSql(O.d, null, null, { contract_id: dctr }, [{ name: 'Этап', start: '2027-01-05', end: '2027-01-20', row_key: 'q1' }]))
    assert.deepEqual(pick(asErr(P.editA, deleteSql(O.d, rq.revision_id))), { code: 'GP403', message: 'admin_only' }, 'есть договор ГПР')
    const del2 = asJson(P.admin, deleteSql(O.d, rq.revision_id))
    assert.deepEqual([del2.revisions, del2.contracts, del2.stages], [1, 1, 1])
    for (const t of TABLES) assert.equal(internal(`select count(*) from public.${t} where object_id = ${lit(O.d)}`), '0', t)
    assert.equal(internal(`select count(*) from public.contracts where id = ${lit(dctr)}`), '1', 'договор реестра остался')
    assert.ok(gc.id)
    // График объекта A не задет.
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.a)}`), '6')
  })

  it('гонки: две операции с одной ожидаемой редакцией — вторая получает stale_revision (и настоящие, двумя сеансами); row_version договора', async () => {
    // Последовательно: второй вызов с той же ожидаемой редакцией.
    const expected = revOf(O.a)
    const k = rowsOf(expected)[3].row_key
    const first = asJson(P.editA, reviseSql(O.a, expected, S.ds1, [{ row_key: k, start: '2027-08-01', end: '2027-08-20' }]))
    S.rev7 = first.revision_id
    assert.deepEqual(pick(asErr(P.editC, reviseSql(O.a, expected, S.ds1, [{ row_key: k, start: '2027-08-02', end: '2027-08-21' }]))), { code: 'GP409', message: 'stale_revision' })
    assert.deepEqual(pick(asErr(P.editC, deleteSql(O.a, expected))), { code: 'GP409', message: 'stale_revision' })
    assert.deepEqual(pick(asErr(P.editC, sourceSql(O.a, expected, { sheet_mode: 'document' }))), { code: 'GP409', message: 'stale_revision' })
    // Настоящая гонка: сеанс 1 держит блокировку объекта (спит до COMMIT), сеанс 2 ждёт и после неё видит новую редакцию.
    const exp2 = S.rev7
    const sessionSql = (uid, body, sleep = '') => `\\set VERBOSITY verbose\nSET client_min_messages = warning;\n${txn('osp-api', { sub: uid, role: 'authenticated' }, `${body};${sleep}`)}\n`
    const runAsync = (script) => new Promise((resolve) => {
      const p = spawn('psql', [...psqlArgs(), '-f', '-'], { env: env() })
      let out = ''
      let err = ''
      p.stdout.on('data', (d) => { out += d })
      p.stderr.on('data', (d) => { err += d })
      p.on('close', (code) => resolve({ ok: code === 0, out: out.split('\n').filter((l) => l !== '' && !TAGS.test(l)), err }))
      p.stdin.end(script)
    })
    const t0 = Date.now()
    const s1 = runAsync(sessionSql(P.editA, reviseSql(O.a, exp2, S.ds1, [{ row_key: k, start: '2027-09-01', end: '2027-09-20' }]), '\nselect pg_sleep(2)'))
    await new Promise((r) => setTimeout(r, 700))
    const s2 = runAsync(sessionSql(P.editC, reviseSql(O.a, exp2, S.ds1, [{ row_key: k, start: '2027-09-02', end: '2027-09-21' }])))
    const [a, b] = await Promise.all([s1, s2])
    assert.equal(a.ok, true, a.err)
    assert.equal(b.ok, false)
    assert.deepEqual(pick(errOf(b)), { code: 'GP409', message: 'stale_revision' })
    assert.ok(Date.now() - t0 >= 1900, 'второй сеанс ждал блокировку')
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.a)}`), '8')
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.a)} and status = 'active'`), '1')
    // Два первых импорта на пустом объекте E: один проходит, второй — stale_revision.
    const rowsE = [{ source_id: 'e1', parent_source_id: null, sort_no: 1, pos_no: '1', code: '01', work_type: 'СМР', name: 'Работа E', start: '2027-01-01', end: '2027-02-01' }]
    const e1 = runAsync(sessionSql(P.editA, importSql(O.e, null, protoSource(), rowsE), '\nselect pg_sleep(1.5)'))
    await new Promise((r) => setTimeout(r, 600))
    const e2 = runAsync(sessionSql(P.editC, importSql(O.e, null, protoSource(), rowsE.map((r) => ({ ...r, name: 'Другая работа E' })))))
    const [ra, rb] = await Promise.all([e1, e2])
    assert.equal(ra.ok, true, ra.err)
    assert.deepEqual(pick(errOf(rb)), { code: 'GP409', message: 'stale_revision' })
    assert.equal(internal(`select count(*) || '|' || min(name) from public.gpr_rows where object_id = ${lit(O.e)}`), '1|Работа E')
    // row_version договора: второй, кто читал ту же версию, получает «Договор изменён другим сотрудником».
    const cur = Number(internal(`select row_version from public.gpr_contracts where id = ${lit(S.gc1)}`))
    assert.equal(asJson(P.editA, saveSql(O.a, S.gc1, cur, { basis_note: 'первый' }, internalJson(`select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'start', start_date, 'end', end_date, 'row_key', row_key, 'sort', sort_no)), '[]'::jsonb) from public.gpr_stages where gpr_contract_id = ${lit(S.gc1)}`))).row_version, cur + 1)
    assert.deepEqual(pick(asErr(P.editC, saveSql(O.a, S.gc1, cur, { basis_note: 'второй' }, []))), { code: 'GP409', message: 'stale_contract' })
    assert.deepEqual(pick(asErr(P.editC, delContractSql(S.gc1, cur))), { code: 'GP409', message: 'stale_contract' })
    assert.equal(internal(`select count(*) from public.gpr_stages where gpr_contract_id = ${lit(S.gc1)}`), '1', 'проигравший ничего не записал')
  })

  it('удаление документа карточки, файла и договора из реестра при живом ГПР проходит без ошибки: ссылки обнуляются, подписи остаются; удаление объекта убирает весь график', () => {
    const oneRev = (id) => internalJson(`select to_jsonb(r) from public.gpr_revisions r where id = ${lit(id)}`)
    // Документы карточки: ДС (основание редакций 2 и 3) и источник.
    assert.equal(oneRev(S.rev2).basis_document_id, S.ds1)
    internal(`DELETE FROM public.object_documents WHERE id = ${lit(S.ds1att)}; DELETE FROM public.object_documents WHERE id = ${lit(S.ds1)}`)
    for (const id of [S.rev2, S.rev3]) {
      const r = oneRev(id)
      assert.deepEqual([r.basis_document_id, r.basis_label], [null, 'ДС № 1 от 01.03.2027'], 'ссылка обнулена, подпись осталась')
    }
    internal(`DELETE FROM public.object_documents WHERE id = ${lit(S.ds2)}`)
    assert.deepEqual([oneRev(S.rev4).source_document_id, oneRev(S.rev4).source_label], [null, 'Дополнительное соглашение № 2 от 01.04.2027'])
    // Файлы: листы редакции и основание договора.
    const sheetIds = S.sheets1.map((s) => s.s3_document_id)
    internal(`DELETE FROM public.s3_documents WHERE id = ANY (${`array[${sheetIds.map(lit).join(',')}]::uuid[]`})`)
    assert.equal(internal(`select count(*) from public.gpr_revision_sheets where revision_id = ${lit(S.rev1)} and s3_document_id is null and file_name like 'лист-%'`), '5', 'ссылки обнулены, имена остались')
    internal(`DELETE FROM public.s3_documents WHERE owner_type = 'contract' AND owner_id = ${lit(S.D2)}`)
    internal(`DELETE FROM public.object_documents WHERE id = ${lit(S.app)}`)
    // Договор ДЕМО-01 удалён из реестра: запись остаётся с этапами и слепком.
    internal(`DELETE FROM public.contracts WHERE id = ${lit(S.demo)}`)
    assert.deepEqual(internalJson(`select jsonb_build_array(contract_id, contract_number, counterparty_name) from public.gpr_contracts where id = ${lit(S.gc1)}`), [null, 'ДЕМО-01', 'ООО Тест Подряд'])
    assert.equal(asJson(P.viewA, statesSql(O.a)).find((s) => s.gpr_contract_id === S.gc1).state, 'missing')
    assert.equal(internal(`select count(*) from public.gpr_stages where gpr_contract_id = ${lit(S.gc1)}`), '1')
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.a)}`), '8')

    // Объект с двумя редакциями, листами и договором: удаление объекта проходит, строк ГПР не остаётся; соседний объект не тронут.
    const sheetE = seed.file('object', O.e, 'лист-e.pdf', 'gpr_sheet')
    const revE = revOf(O.e)
    const dsE = seed.doc(O.e, 'additional_agreement', 'ДС E', { number: '1', date: '2027-02-02' })
    const rE2 = asJson(P.editA, reviseSql(O.e, revE, dsE, [{ row_key: 'e1', start: '2027-01-05', end: '2027-02-05' }]))
    asJson(P.editA, sourceSql(O.e, rE2.revision_id, { sheets: [{ page: 3, s3_document_id: sheetE }] }))
    const ctrE = seed.contract({ objectId: O.e, number: 'Е-1', counterparty: P.cp })
    asJson(P.editC, saveSql(O.e, null, null, { contract_id: ctrE }, [{ name: 'Этап E', start: '2027-01-10', end: '2027-01-30', row_key: 'e1' }]))
    assert.deepEqual(TABLES.map((t) => Number(internal(`select count(*) from public.${t} where object_id = ${lit(O.e)}`))), [2, 1, 2, 1, 1])
    internal(`DELETE FROM public.contracts WHERE object_id = ${lit(O.e)}; DELETE FROM public.objects WHERE id = ${lit(O.e)}`)
    for (const t of TABLES) assert.equal(internal(`select count(*) from public.${t} where object_id = ${lit(O.e)}`), '0', t)
    assert.equal(internal(`select count(*) from public.gpr_revisions where object_id = ${lit(O.a)}`), '8')
  })

  it('откат убирает функции и правила чтения, данные остаются; повторное применение возвращает работу с ними', () => {
    const rowsBefore = Number(internal(`select count(*) from public.gpr_rows`))
    const staged = internal(`select count(*) from public.gpr_stages`)
    assert.ok(rowsBefore > 0)
    psqlAt(db.port, null, { file: ROLLBACK })
    psqlAt(db.port, null, { file: ROLLBACK }) // повтор отката безопасен
    assert.equal(sql(`select count(*) from pg_proc where proname like 'gpr\\_%' and pronamespace in ('public'::regnamespace, 'osp_private'::regnamespace)`), '0')
    assert.equal(sql(`select count(*) from pg_policy where polrelid in (${TABLES.map((t) => `'public.${t}'::regclass`).join(',')}) and polname like '%\\_read'`), '0')
    assert.equal(sql(`select count(*) from osp_meta.policy_roles where table_name like 'gpr\\_%'`), '0')
    assert.equal(internal(`select count(*) from public.gpr_rows`), String(rowsBefore), 'данные остались')
    assert.equal(internal(`select count(*) from public.gpr_stages`), staged)
    for (const t of TABLES) assert.equal(count(P.admin, t), 0, `${t}: после отката вошедшему строк не видно`)
    assert.equal(asErr(P.admin, statesSql(O.a)).code, '42883', 'функции нет')
    const out = psqlAt(db.port, null, { file: BACKUP_CHECK })
    assert.match(out, /^FAIL /m, 'проверка для прода видит, что миграции нет')
    // Повторное применение.
    psqlAt(db.port, null, { file: MIGRATION })
    handOver()
    assert.doesNotMatch(psqlAt(db.port, null, { file: BACKUP_CHECK }), /^FAIL/m)
    assert.equal(count(P.viewA, 'gpr_rows', `object_id = ${lit(O.a)}`), Number(internal(`select count(*) from public.gpr_rows where object_id = ${lit(O.a)}`)), 'после повторного применения данные снова читаются')
    assert.ok(count(P.editA, 'gpr_revisions') > 0)
    assert.equal(asJson(P.viewA, statesSql(O.a)).length > 0, true)
    const dsAfter = seed.doc(O.a, 'additional_agreement', 'Дополнительное соглашение', { number: '9', date: '2027-10-10' })
    const after = asJson(P.editA, reviseSql(O.a, revOf(O.a), dsAfter, [{ row_key: FIX[2].source_id, start: '2027-01-04', end: '2027-04-23' }]))
    assert.equal(after.created, true, 'функции снова работают')
  })
})

