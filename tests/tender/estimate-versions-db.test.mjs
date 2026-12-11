// Версии вкладки «ВОР» тендера (миграция 20270317_tender_estimate_versions, обе базы; этап Э1 плана
// .local/estimat-live-vor-plan-2026-12-10.md, §7.5) на слепке схемы прода с миграциями-кандидатами (Docker). Один и тот же набор
// сценариев идёт на двух вариантах:
//   • Supabase — supabase/migrations: политики TO authenticated, роль authenticated без прав суперпользователя;
//   • Яндекс — migration/yandex: на слепок накатывается заготовка закрытой схемы (osp_private.bypass / role_in, osp_meta.policy_roles),
//     запросы вошедшего идут под учёткой без прав суперпользователя (как через шлюз). migrate.sh с проверкой прав под одну учётку на
//     копии прода здесь не запускается (копии нет) — это делает tests/db/yandex-migrations.test.mjs.
// Проверяем:
//   • бэкфилл: каждой паре (тендер, ВОР) — версия legacy № 1, строки без ВОР — «Основная смета», число строк сходится, updated_at и КП
//     не тронуты; миграция без нужного (osp_can) не применяется и ничего не оставляет; повтор безопасен;
//   • замена: без КП — как раньше (строки и версия удалены, номер версии тот же); с КП — прежняя версия и её строки с отметкой,
//     КП остаются на своих строках с прежними объёмами, новая версия — следующий номер; «Удалить ВОР» с КП и без; история тендера;
//   • гонка: устаревшая p_expected_version — 40001 (expected_version), ничего не меняется; две замены одновременно — вторая ждёт и
//     получает отказ; КП, которое загружают во время замены, учитывается (прежняя версия остаётся);
//   • проверки состава и источника; права (правка «Тендеров» — да; просмотр, «Тендеры на материалы», без разделов, подрядчик,
//     заблокированный, чужая учётка, без входа — нет); таблицу версий читают просмотр «Тендеров» и «Тендеров на материалы»;
//   • сторож: прямые вставка и удаление строк ВОР, смена версии и отметки — отказ (прежний клиент после миграции ничего не меняет);
//     удаление тендера уносит версии, строки и КП;
//   • проверка для прода до миграции — FAIL, а не ошибка, после — все OK; откат возвращает прежнюю запись и оставляет данные;
//     после отката и прежней записи миграция ложится снова.
// Нужны Docker и psql. Люди, тендеры, позиции и цены вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'

const NAME = '20270317_tender_estimate_versions'
const file = (...p) => path.join(ROOT, ...p)
const MIGRATION = file('supabase', 'migrations', `${NAME}.sql`)
const YANDEX = file('migration', 'yandex', `${NAME}.sql`)
const YANDEX_CHECK = file('migration', 'yandex', `${NAME}.check.sql`)
const CHECK = file('migration', 'backup', 'checks', `${NAME}.sql`)
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (text) => text.replace(/--.*$/gm, '')
const skip = skipReason()

const FUNCTIONS = ['tender_estimate_items_guard', 'tender_estimate_replace']
const U = {
  admin: '00000000-0000-4000-8000-00000000a701',
  tender: '00000000-0000-4000-8000-00000000a702', // правка «Тендеров»
  view: '00000000-0000-4000-8000-00000000a703', // просмотр «Тендеров»
  materials: '00000000-0000-4000-8000-00000000a704', // правка «Тендеров на материалы», «Тендеров» нет
  none: '00000000-0000-4000-8000-00000000a705', // роль без разделов
  contractor: '00000000-0000-4000-8000-00000000a706', // организация подрядчика; у роли права на «Тендеры» выданы
  blocked: '00000000-0000-4000-8000-00000000a707', // правка «Тендеров», но заблокирован
  stranger: '00000000-0000-4000-8000-00000000a708', // вошёл, строки в user_roles нет
}
const OBJ = '00000000-0000-4000-8000-00000000b701'
const T1 = '00000000-0000-4000-8000-00000000c701' // три ВОР: «ОВ» (КП), без ВОР (= «Основная смета»), «ВК»
const T2 = '00000000-0000-4000-8000-00000000c702' // удаляется целиком
const T3 = '00000000-0000-4000-8000-00000000c703' // гонки
const CP1 = '00000000-0000-4000-8000-00000000d701'
const CP2 = '00000000-0000-4000-8000-00000000d702'
const DOC_T2 = '00000000-0000-4000-8000-00000000e701'

const lit = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
const jlit = (v) => `${lit(JSON.stringify(v))}::jsonb`

// До миграции: права, тендеры, строки ВОР в прежнем виде (без версий) и КП на строку «ОВ».
const SEED = `
  insert into public.roles (key, label, is_system) values
    ('v_tender', 'Тест: тендерный отдел', false), ('v_view', 'Тест: просмотр тендеров', false),
    ('v_materials', 'Тест: снабжение', false), ('v_none', 'Тест: без разделов', false),
    ('v_contractor', 'Тест: роль подрядчика с правами', false)
  on conflict (key) do nothing;
  insert into public.role_permissions (role, section, can_view, can_edit) values
    ('v_tender', 'tenders', true, true), ('v_view', 'tenders', true, false),
    ('v_materials', 'tenders_materials', true, true), ('v_contractor', 'tenders', true, true);
  insert into public.counterparties (id, name) values ('${CP1}', 'ООО Тест ВОР 1'), ('${CP2}', 'ООО Тест ВОР 2');
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, counterparty_id) values
    ('${U.admin}', 'admin', true, false, 'Админов А. А.', null),
    ('${U.tender}', 'v_tender', true, false, 'Тендеров Т. Т.', null),
    ('${U.view}', 'v_view', true, false, 'Смотров С. С.', null),
    ('${U.materials}', 'v_materials', true, false, 'Снабженцев С. С.', null),
    ('${U.none}', 'v_none', true, false, 'Безразделов Б. Б.', null),
    ('${U.contractor}', 'v_contractor', true, false, 'Подрядов П. П.', '${CP1}'),
    ('${U.blocked}', 'v_tender', false, true, 'Блокиров Б. Б.', null);
  insert into public.objects (id, name, address) values ('${OBJ}', 'ЖК Версии ВОР', 'Москва');
  insert into public.tenders (id, work_description, object_id, status) values
    ('${T1}', 'Инженерные системы', '${OBJ}', 'Идет тендерная процедура'),
    ('${T2}', 'Кровля', '${OBJ}', 'Идет тендерная процедура'),
    ('${T3}', 'Благоустройство', '${OBJ}', 'Идет тендерная процедура');
  insert into public.tender_estimate_items (tender_id, estimate_name, row_number, cost_name, unit, work_volume, is_section, created_at, updated_at) values
    ('${T1}', 'ОВ', 1, 'Раздел ОВ', null, null, true, '2026-11-01 10:00+03', '2026-11-02 10:00+03'),
    ('${T1}', 'ОВ', 2, 'Монтаж воздуховодов', 'м2', 120, false, '2026-11-01 10:00+03', '2026-11-02 10:00+03'),
    ('${T1}', 'ОВ', 3, 'Монтаж вентиляторов', 'шт', 4, false, '2026-11-01 10:00+03', '2026-11-02 10:00+03'),
    ('${T1}', null, 1, 'Подготовка площадки', 'м2', 300, false, '2026-10-01 10:00+03', '2026-10-01 10:00+03'),
    ('${T1}', null, 2, 'Вывоз мусора', 'т', 12, false, '2026-10-01 10:00+03', '2026-10-01 10:00+03'),
    ('${T1}', 'ВК', 1, 'Прокладка труб', 'м', 500, false, '2026-11-05 10:00+03', '2026-11-05 10:00+03'),
    ('${T1}', 'ВК', 2, 'Монтаж насосов', 'шт', 2, false, '2026-11-05 10:00+03', '2026-11-05 10:00+03'),
    ('${T1}', 'ВК', 3, 'Опрессовка', 'м', 500, false, '2026-11-05 10:00+03', '2026-11-05 10:00+03'),
    ('${T1}', 'ВК', 4, 'Изоляция', 'м', 480, false, '2026-11-05 10:00+03', '2026-11-05 10:00+03'),
    ('${T2}', 'Основная смета', 1, 'Устройство кровли', 'м2', 900, false, '2026-11-10 10:00+03', '2026-11-10 10:00+03'),
    ('${T2}', 'Основная смета', 2, 'Водосток', 'м', 80, false, '2026-11-10 10:00+03', '2026-11-10 10:00+03');
  insert into public.tender_counterparty_proposals (tender_id, counterparty_id, estimate_item_id, unit_price_works, total_works)
    select '${T1}', '${CP1}', id, 450, 54000 from public.tender_estimate_items where tender_id = '${T1}' and estimate_name = 'ОВ' and row_number = 2;
  insert into public.tender_counterparty_proposals (tender_id, counterparty_id, estimate_item_id, unit_price_works, total_works)
    select '${T2}', '${CP2}', id, 700, 630000 from public.tender_estimate_items where tender_id = '${T2}' and row_number = 1;
  insert into public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category)
    values ('${DOC_T2}', 'tender', '${T2}', 'tenders/${T2}/vor.xlsx', 'ВОР кровля.xlsx', 'vor_statement');`

// Строки разбора Excel, как их шлёт вкладка «ВОР».
const rows = (names, { volume = 10, start = 1 } = {}) => names.map((n, i) => ({
  row_number: start + i, code: null, cost_type: '1', cost_name: n, calculation_note: null, unit: 'м2', work_volume: volume + i,
  material_consumption: null, is_section: false, original_row_number: String(start + i), outline_level: 1,
}))

// psql с подробной ошибкой (код SQLSTATE и подсказка).
function runVerbose(port, script) {
  const res = spawnSync('psql', ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    input: `\\set VERBOSITY verbose\nSET client_min_messages = warning;\n${script}\n`, encoding: 'utf8', env: { ...process.env, PGPASSWORD: '', PGSSLMODE: 'disable' } })
  return parseResult(res.status, res.stdout, res.stderr)
}
function parseResult(status, stdout, stderr) {
  const m = (stderr || '').match(/ERROR:\s+(?:([0-9A-Z]{5}):\s+)?(.*)/)
  return { ok: status === 0, out: (stdout || '').trim(), code: m?.[1] || null, message: (m?.[2] || '').trim(),
    hint: (stderr || '').match(/^HINT:\s+(.*)$/m)?.[1] || null }
}
// То же — без ожидания: для одновременных сеансов.
function runAsync(port, script) {
  return new Promise((resolve) => {
    const child = spawn('psql', ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'],
      { env: { ...process.env, PGPASSWORD: '', PGSSLMODE: 'disable' } })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('close', (status) => resolve({ ...parseResult(status, out, err), at: Date.now() }))
    child.stdin.end(`\\set VERBOSITY verbose\nSET client_min_messages = warning;\n${script}\n`)
  })
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const files = () => ({ MIGRATION, YANDEX, YANDEX_CHECK, CHECK, ROLLBACK })

// ── Файлы, шлюз, клиент (Docker не нужен) ─────────────────────────────────────────────────────────────
describe('Версии ВОР: файлы миграции, проверок, отката, шлюз и клиент', () => {
  it('файлы миграции, проверок и отката есть в обеих ветках', () => {
    for (const [name, f] of Object.entries(files())) assert.ok(fs.existsSync(f), `${name}: ${f}`)
  })

  it('миграция Яндекса: только SQL (без BEGIN/COMMIT, команд psql, CONCURRENTLY и ролей Supabase); SECURITY DEFINER — с отметкой osp:internal', () => {
    const code = stripComments(read(YANDEX))
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im)
    assert.doesNotMatch(code, /^\s*\\/m)
    assert.doesNotMatch(code, /concurrently/i)
    assert.doesNotMatch(code, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i)
    assert.doesNotMatch(code, /CREATE TABLE (?!IF NOT EXISTS)/)
    const chunks = read(YANDEX).split(/^(?=CREATE OR REPLACE FUNCTION )/m).filter((c) => c.startsWith('CREATE OR REPLACE FUNCTION '))
    assert.equal(chunks.length, 2)
    for (const text of chunks) {
      const header = text.slice(0, text.indexOf('AS $$'))
      assert.match(header, /SECURITY DEFINER/)
      assert.match(header, /SET application_name = 'osp:internal'/)
      assert.match(header, /SET search_path = public, pg_temp/)
    }
    assert.match(code, /ALTER TABLE public\.tender_estimate_versions FORCE ROW LEVEL SECURITY;/)
    assert.match(code, /CREATE POLICY osp_internal ON public\.tender_estimate_versions FOR ALL TO PUBLIC/)
    const policies = [...code.matchAll(/CREATE POLICY (\w+) ON public\.(\w+)[\s\S]*?;/g)].filter((m) => m[1] !== 'osp_internal')
    assert.equal(policies.length, 1)
    assert.match(policies[0][0], /CASE WHEN \(SELECT osp_private\.bypass\(\)\) THEN true/)
    assert.match(policies[0][0], /osp_private\.role_in\('authenticated'\)/)
    // Нужное проверяется раньше первого изменения.
    assert.ok(code.indexOf("to_regprocedure('public.osp_can(text, text)')") < code.indexOf('CREATE TABLE'))
  })

  it('обе линии: те же функции с теми же телами, те же таблица, столбцы, индексы, триггер и бэкфилл; Supabase — в транзакции, без отметки', () => {
    const plain = (sql) => sql.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
    const fns = (sql) => Object.fromEntries([...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(([^)]*)\)[\s\S]*?AS \$\$([\s\S]*?)\$\$;/g)]
      .map((m) => [m[1], { args: plain(m[2]), body: plain(m[3]), header: m[0].slice(0, m[0].indexOf('AS $$')) }]))
    const a = fns(read(MIGRATION))
    const b = fns(read(YANDEX))
    assert.deepEqual(Object.keys(a).sort(), FUNCTIONS)
    assert.deepEqual(Object.keys(b).sort(), FUNCTIONS)
    for (const f of FUNCTIONS) {
      assert.equal(b[f].args, a[f].args, f)
      assert.equal(b[f].body.replace(/public\.osp_object_scope/g,'public.doc_check_scope'), a[f].body, `тело ${f}`)
      assert.doesNotMatch(a[f].header, /application_name/, `в Supabase без отметки: ${f}`)
    }
    // Отличаются только транзакция, служебная отметка и штатный helper охвата каждой базы.
    assert.match(a.tender_estimate_replace.body,/public\.doc_check_scope\(\)/)
    assert.match(b.tender_estimate_replace.body,/public\.osp_object_scope\(\)/)
    for(const body of [a.tender_estimate_replace.body,b.tender_estimate_replace.body]){
      assert.ok(body.indexOf('tender_estimate_scope:')<body.indexOf('FOR SHARE'))
      assert.ok(body.indexOf('FOR SHARE')<body.indexOf('v_scope := public.'))
      assert.ok(body.indexOf('v_scope := public.')<body.indexOf("hashtextextended('tender_estimate:'"))
    }
    const upToRights = (sql) => plain(sql.slice(0, sql.indexOf('-- ── 6. Права')))
      .replace(/BEGIN; SET LOCAL lock_timeout = '10s'; /, '').replace(/ SET application_name = 'osp:internal'/g, '').replace(/public\.osp_object_scope/g,'public.doc_check_scope')
    assert.equal(upToRights(read(YANDEX)), upToRights(read(MIGRATION)))
    const supa = read(MIGRATION)
    assert.match(supa, /^BEGIN;/m)
    assert.match(supa, /^COMMIT;/m)
    assert.match(supa, /REVOKE ALL ON TABLE public\.tender_estimate_versions FROM PUBLIC, anon, authenticated;/)
    assert.match(supa, /GRANT SELECT ON TABLE public\.tender_estimate_versions TO authenticated;/)
    assert.match(supa, /REVOKE ALL ON FUNCTION public\.tender_estimate_replace\(uuid, text, jsonb, uuid, text, uuid, uuid\) FROM PUBLIC, anon;/)
  })

  it('проверки только читают каталог; откат не удаляет таблиц, столбцов и данных', () => {
    for (const f of [CHECK, YANDEX_CHECK]) {
      const code = stripComments(read(f)).replace(/'(?:[^']|'')*'/g, "''").toLowerCase()
      assert.doesNotMatch(code, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke)\b/, f)
    }
    const rb = stripComments(read(ROLLBACK))
    assert.doesNotMatch(rb, /DROP TABLE|TRUNCATE|DROP COLUMN|DELETE FROM public\./i)
    assert.match(rb, /DROP TRIGGER IF EXISTS tender_estimate_items_guard ON public\.tender_estimate_items;/)
    assert.match(rb, /DROP FUNCTION IF EXISTS public\.tender_estimate_items_guard\(\);/)
    assert.match(rb, /DROP FUNCTION IF EXISTS public\.tender_estimate_replace\(uuid, text, jsonb, uuid, text, uuid, uuid\);/)
    assert.match(rb, /ALTER COLUMN version_id DROP NOT NULL/)
    const head = read(ROLLBACK).split('\nBEGIN;')[0]
    assert.match(head, /ОСТАЁТСЯ/)
    assert.ok(head.includes(`--   delete from osp_meta.schema_migrations where name = '${NAME}';`))
    assert.doesNotMatch(rb, /schema_migrations/, 'сам откат строку учёта не трогает')
  })

  it('шлюз (решение 2026-12-10, В-доп. 6): версии — только чтение, функция — правка «Тендеров», строки ВОР — только чтение; подрядчику ничего', () => {
    const dir = file('server', 'osp-api', 'src', 'data')
    const json = (n) => JSON.parse(read(path.join(dir, n)))
    const allow = json('allow.json')
    const sections = json('db-sections.json')
    assert.deepEqual(allow.tables.tender_estimate_versions, { authenticated: ['select'] })
    assert.deepEqual(allow.tables.tender_estimate_items, { authenticated: ['select'] })
    assert.deepEqual(allow.rpc.tender_estimate_replace, ['authenticated'])
    const READ = [{ any: [['tenders', 'view'], ['tenders_materials', 'view']] }]
    const v = sections.tables.tender_estimate_versions
    assert.deepEqual([v.read, v.select, v.insert, v.update, v.delete], ['reference', READ, undefined, undefined, undefined])
    const items = sections.tables.tender_estimate_items
    assert.deepEqual([items.select, items.insert, items.update, items.delete], [READ, 'none', 'none', 'none'])
    assert.deepEqual(sections.rpc.tender_estimate_replace.call, [{ any: [['tenders', 'edit']] }])
    assert.equal(sections.rpc.tender_estimate_replace.kind, 'write')
    assert.equal(allow.rpc.tender_estimate_items_guard, undefined, 'сторож интерфейсу не нужен')
    for (const n of ['allow-contractor.json', 'allow-self-contractor.json']) {
      assert.doesNotMatch(read(path.join(dir, n)), /tender_estimate_versions|tender_estimate_replace/, `${n}: подрядчику версии не открываются`)
    }
    const annotated = [...read(YANDEX).matchAll(/^-- osp:allow (table|rpc) (\w+) (.*)$/gm)].map((m) => `${m[1]} ${m[2]} ${m[3]}`).sort()
    assert.deepEqual(annotated, [
      'rpc tender_estimate_replace authenticated',
      'table tender_estimate_items authenticated=select',
      'table tender_estimate_versions authenticated=select'])
  })

  it('прежний портал не трогаем: миграция не в списке миграций-кандидатов', () => {
    assert.doesNotMatch(read(file('tests', 'db', 'baseline', 'candidate-migrations.txt')), /20270317|tender_estimate_versions/)
  })

  it('клиент: страница тендера пишет ВОР только через сервис (функция замены), прямых удаления и вставки строк ВОР в ней нет', () => {
    const page = read(file('src', 'pages', 'TenderDetailPage.jsx'))
    assert.doesNotMatch(page, /from\('tender_estimate_items'\)\s*\.(delete|insert|upsert|update)\(/)
    assert.match(page, /replaceTenderEstimate\(\{/)
    assert.match(page, /allEstimateItems\.filter\(isCurrentEstimateRow\)/)
    // Редактор Э9 хранит согласованный снимок строк и версий вместе,
    // включая пустую текущую редакцию; непроверенный снимок не показываем.
    assert.match(page, /const snapshot = await loadEditorEstimateSnapshot\(tenderId\)/)
    assert.match(page, /setEditor\(\{tenderId,status:'ready',snapshot\}\)/)
    assert.match(page, /allEstimateItems=useMemo\(\(\)=>editorReady\?editor\.snapshot\.rows:\[\]/)
    // Прямую запись строк ВОР в src/ делает только прежний путь сервиса (до миграции).
    const writers = spawnSync('grep', ['-rlE', "from\\('tender_estimate_items'\\)\\s*\\.(delete|insert|upsert|update)\\(", file('src')], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean)
    assert.deepEqual(writers.map((w) => path.relative(ROOT, w)), [path.join('src', 'services', 'tenderEstimate.js')])
  })
})

// ── Общий набор сценариев для двух вариантов базы ─────────────────────────────────────────────────────
// ctx(): { sql — служебная операция без токена (владелец); as(uid, text[, role]); tryAs(uid, text[, role]) — то же с кодом ошибки;
// script(uid, text) — текст сеанса вошедшего для одновременных запусков; internal; port; kind }.
function scenarios(ctx, state) {
  const count = (table, where = 'true') => ctx().sql(`select count(*) from public.${table} where ${where}`)
  const versions = (tender, name) => JSON.parse(ctx().sql(`select coalesce(json_agg(json_build_object('id', id, 'seq', seq, 'source', source,
      'rows', rows_count, 'current', superseded_at is null, 'by', created_by, 'doc', s3_document_id) order by seq, created_at), '[]'::json)
    from public.tender_estimate_versions where tender_id = '${tender}' and estimate_name = ${lit(name)}`))
  const current = (tender, name) => versions(tender, name).find((v) => v.current) || null
  const replace = (uid, tender, name, list, expected, extra = '') => `select public.tender_estimate_replace('${tender}', ${lit(name)}, ${jlit(list)},
    ${expected ? `'${expected}'` : 'null'}${extra})`
  const call = (uid, ...args) => JSON.parse(ctx().as(uid, replace(uid, ...args)))
  const attempt = (uid, ...args) => ctx().tryAs(uid, replace(uid, ...args))
  const editor = U.tender
  const kpOn = (tender) => JSON.parse(ctx().sql(`select coalesce(json_agg(json_build_object('cp', p.counterparty_id, 'name', i.cost_name,
      'volume', i.work_volume::text, 'price', p.unit_price_works::text, 'current', i.superseded_at is null, 'version', i.version_id) order by p.counterparty_id, i.row_number), '[]'::json)
    from public.tender_counterparty_proposals p join public.tender_estimate_items i on i.id = p.estimate_item_id where p.tender_id = '${tender}'`))

  describe('бэкфилл', () => {
    it('каждой паре (тендер, ВОР) — версия legacy № 1; строки без ВОР — «Основная смета»; число строк сходится; КП на месте', () => {
      assert.deepEqual(versions(T1, 'ОВ').map((v) => [v.seq, v.source, v.rows, v.current, v.by]), [[1, 'legacy', 3, true, null]])
      assert.deepEqual(versions(T1, 'Основная смета').map((v) => [v.seq, v.source, v.rows]), [[1, 'legacy', 2]])
      assert.deepEqual(versions(T1, 'ВК').map((v) => [v.seq, v.rows]), [[1, 4]])
      assert.deepEqual(versions(T2, 'Основная смета').map((v) => [v.seq, v.rows]), [[1, 2]])
      assert.equal(count('tender_estimate_versions'), '4')
      assert.equal(count('tender_estimate_items', 'version_id is null or superseded_at is not null'), '0')
      assert.equal(ctx().sql(`select sum(rows_count) from public.tender_estimate_versions`), count('tender_estimate_items'))
      assert.equal(count('tender_estimate_items', `tender_id = '${T1}' and estimate_name is null`), '2', 'строки без ВОР остаются без ВОР')
      assert.equal(count('tender_counterparty_proposals'), '2')
    })

    it('бэкфилл не тронул «кто изменил» (updated_at) и содержимое строк', () => {
      assert.equal(ctx().sql(`select md5(string_agg(id::text || coalesce(updated_at::text, '') || cost_name || coalesce(work_volume::text, ''), ',' order by id))
        from public.tender_estimate_items`), state.itemsBefore)
    })
  })

  describe('замена состава', () => {
    it('без КП — как раньше: прежние строки и версия удалены, номер версии тот же; источник, автор, история тендера', () => {
      const before = current(T1, 'ВК')
      const res = call(editor, T1, 'ВК', rows(['Трубы', 'Насосы']), before.id)
      assert.deepEqual([res.seq, res.rows, res.previous_version_id, res.previous_seq, res.previous_kept, res.kp_counterparties],
        [1, 2, before.id, 1, false, 0])
      assert.deepEqual(versions(T1, 'ВК').map((v) => [v.id, v.seq, v.source, v.rows, v.current, v.by]),
        [[res.version_id, 1, 'manual_import', 2, true, editor]])
      assert.equal(count('tender_estimate_items', `tender_id = '${T1}' and estimate_name = 'ВК'`), '2')
      assert.equal(ctx().sql(`select string_agg(cost_name || ':' || work_volume::text, ',' order by row_number) from public.tender_estimate_items
        where version_id = '${res.version_id}'`), 'Трубы:10.0000,Насосы:11.0000')
      const log = JSON.parse(ctx().sql(`select json_agg(json_build_object('d', description, 'old', old_value, 'new', new_value, 'by', changed_by_name)
        order by changed_at) from public.tender_audit_log where tender_id = '${T1}' and event_type = 'vor_replaced'`))
      assert.equal(log.length, 1)
      assert.equal(log[0].d, 'ВОР «ВК»: состав заменён: 2 поз. (было 4)')
      assert.deepEqual([log[0].old.version_id, log[0].old.kept, log[0].new.version_id, log[0].new.rows], [before.id, false, res.version_id, 2])
      assert.equal(log[0].by, 'Тендеров Т. Т.')
    })

    it('с КП — прежняя версия и её строки остаются с отметкой, КП на своих строках с прежними объёмами; новая версия — № 2', () => {
      const before = current(T1, 'ОВ')
      const kpBefore = kpOn(T1)
      const res = call(editor, T1, 'ОВ', rows(['Воздуховоды', 'Вентиляторы', 'Решётки'], { volume: 200 }), before.id)
      assert.deepEqual([res.seq, res.rows, res.previous_version_id, res.previous_seq, res.previous_kept, res.kp_counterparties],
        [2, 3, before.id, 1, true, 1])
      assert.deepEqual(versions(T1, 'ОВ').map((v) => [v.seq, v.source, v.rows, v.current]), [[1, 'legacy', 3, false], [2, 'manual_import', 3, true]])
      // Строки прежней версии: все с отметкой (та же, что у версии), с прежними номерами; текущие — только новые.
      assert.equal(ctx().sql(`select count(*) from public.tender_estimate_items i join public.tender_estimate_versions v on v.id = i.version_id
        where i.version_id = '${before.id}' and i.superseded_at = v.superseded_at and i.superseded_at is not null`), '3')
      assert.equal(count('tender_estimate_items', `tender_id = '${T1}' and estimate_name = 'ОВ' and superseded_at is null`), '3')
      assert.equal(count('tender_estimate_items', `tender_id = '${T1}' and estimate_name = 'ОВ' and row_number = 2`), '2', 'номер строки повторяется у прежней версии')
      const kpAfter = kpOn(T1)
      assert.deepEqual(kpAfter.map(({ cp, name, volume, price }) => ({ cp, name, volume, price })),
        kpBefore.map(({ cp, name, volume, price }) => ({ cp, name, volume, price })), 'КП и объёмы под ним не изменились')
      assert.deepEqual(kpAfter.map((k) => [k.current, k.version]), [[false, before.id]])
      assert.equal(ctx().sql(`select description from public.tender_audit_log where tender_id = '${T1}' and event_type = 'vor_replaced'
        and new_value ->> 'version_id' = '${res.version_id}'`), 'ВОР «ОВ»: загружена версия 2 (3 поз.); версия 1 сохранена — на неё есть КП (1 орг.)')
      state.ovV2 = res.version_id
    })

    it('замена текущей версии без КП (прежняя с КП остаётся): номер текущей тот же, прежняя версия не трогается', () => {
      const res = call(editor, T1, 'ОВ', rows(['Воздуховоды', 'Вентиляторы']), state.ovV2)
      assert.deepEqual([res.seq, res.previous_kept], [2, false])
      assert.deepEqual(versions(T1, 'ОВ').map((v) => [v.seq, v.rows, v.current]), [[1, 3, false], [2, 2, true]])
      assert.equal(kpOn(T1).length, 1)
      state.ovV2 = res.version_id
    })

    it('«Удалить ВОР» (пустой состав): без КП — версия и строки удалены; с КП — версия остаётся прежней; текущей нет; новая загрузка — следующий номер', () => {
      const mainV = current(T1, 'Основная смета')
      const gone = call(editor, T1, 'Основная смета', [], mainV.id)
      assert.deepEqual([gone.version_id, gone.seq, gone.rows, gone.previous_kept], [null, null, 0, false])
      assert.equal(count('tender_estimate_items', `tender_id = '${T1}' and coalesce(estimate_name, 'Основная смета') = 'Основная смета'`), '0', 'и строки без ВОР')
      assert.equal(count('tender_estimate_versions', `tender_id = '${T1}' and estimate_name = 'Основная смета'`), '0')
      assert.equal(ctx().sql(`select description from public.tender_audit_log where tender_id = '${T1}' and old_value ->> 'version_id' = '${mainV.id}'`),
        'ВОР «Основная смета»: удалён (2 поз.)')
      // Удалить ВОР, которого нет, — ничего не меняется и в историю не пишется.
      const logs = count('tender_audit_log', `tender_id = '${T1}'`)
      assert.deepEqual(call(editor, T1, 'Основная смета', [], null), { version_id: null, seq: null, rows: 0, previous_version_id: null, previous_seq: null, previous_kept: false, kp_counterparties: 0 })
      assert.equal(count('tender_audit_log', `tender_id = '${T1}'`), logs)

      // КП на текущую версию «ОВ» → удаление оставляет её прежней.
      ctx().sql(`insert into public.tender_counterparty_proposals (tender_id, counterparty_id, estimate_item_id, unit_price_works)
        select '${T1}', '${CP2}', id, 99 from public.tender_estimate_items where version_id = '${state.ovV2}' and row_number = 1`)
      const kept = call(editor, T1, 'ОВ', [], state.ovV2)
      assert.deepEqual([kept.version_id, kept.previous_kept, kept.kp_counterparties, kept.previous_seq], [null, true, 1, 2])
      assert.deepEqual(versions(T1, 'ОВ').map((v) => [v.seq, v.current]), [[1, false], [2, false]])
      assert.equal(count('tender_estimate_items', `tender_id = '${T1}' and estimate_name = 'ОВ' and superseded_at is null`), '0')
      assert.equal(kpOn(T1).length, 2, 'оба КП на месте')
      // Новая загрузка: текущей нет (expected = null), номер — следующий после прежних.
      const again = call(editor, T1, 'ОВ', rows(['Воздуховоды']), null)
      assert.equal(again.seq, 3)
      assert.deepEqual(versions(T1, 'ОВ').map((v) => [v.seq, v.current]), [[1, false], [2, false], [3, true]])
      state.ovV3 = again.version_id
    })

    it('файл версии — только этого тендера; сохраняется в версии', () => {
      const r = attempt(editor, T1, 'Из файла', rows(['Позиция']), null, `, 'manual_import', null, '${DOC_T2}'`)
      assert.deepEqual([r.ok, r.code], [false, '22023'])
      assert.match(r.message, /файл ВОР — не этого тендера/)
      const v = call(editor, T2, 'Из файла', rows(['Позиция']), null, `, 'manual_import', null, '${DOC_T2}'`)
      assert.equal(versions(T2, 'Из файла')[0].doc, DOC_T2)
      assert.equal(v.seq, 1)
    })
  })

  describe('гонка версий', () => {
    it('устаревшая или чужая p_expected_version — 40001 (expected_version), ничего не меняется', () => {
      const cur = current(T1, 'ВК')
      const snapshot = () => [JSON.stringify(versions(T1, 'ВК')), count('tender_estimate_items', `tender_id = '${T1}'`), count('tender_audit_log')]
      const before = snapshot()
      for (const [label, expected] of [['прежняя версия', state.ovV2], ['пусто при существующем ВОР', null], ['чужой ВОР', state.ovV3]]) {
        const r = attempt(editor, T1, 'ВК', rows(['Чужая замена']), expected)
        assert.deepEqual([r.ok, r.code, r.hint], [false, '40001', 'expected_version'], label)
        assert.match(r.message, /ВОР «ВК» уже изменили — обновите страницу/)
      }
      const fresh = attempt(editor, T1, 'Новый ВОР', rows(['x']), cur.id)
      assert.deepEqual([fresh.code, fresh.hint], ['40001', 'expected_version'], 'у нового ВОР версии нет')
      assert.deepEqual(snapshot(), before)
      // Повтор той же замены (двойное нажатие): первая проходит, вторая — отказ.
      const first = call(editor, T1, 'ВК', rows(['Трубы', 'Насосы', 'Арматура']), cur.id)
      assert.equal(first.rows, 3)
      assert.equal(attempt(editor, T1, 'ВК', rows(['Трубы', 'Насосы', 'Арматура']), cur.id).code, '40001')
    })

    it('две замены одновременно с одной версией: вторая ждёт первую и получает отказ; итог — состав первой', async () => {
      const base = call(editor, T3, 'Гонка', rows(['Исходная']), null)
      const a = runAsync(ctx().port(), ctx().script(editor, `${replace(editor, T3, 'Гонка', rows(['Первая', 'Первая-2']), base.version_id)}; select pg_sleep(1.5)`))
      await sleep(400)
      const startedB = Date.now()
      const b = runAsync(ctx().port(), ctx().script(editor, replace(editor, T3, 'Гонка', rows(['Вторая']), base.version_id)))
      const [ra, rb] = await Promise.all([a, b])
      assert.equal(ra.ok, true, ra.message)
      assert.deepEqual([rb.ok, rb.code, rb.hint], [false, '40001', 'expected_version'])
      assert.ok(rb.at - startedB >= 800, 'вторая ждала первую')
      assert.equal(ctx().sql(`select string_agg(cost_name, ',' order by row_number) from public.tender_estimate_items
        where tender_id = '${T3}' and estimate_name = 'Гонка' and superseded_at is null`), 'Первая,Первая-2')
      assert.equal(count('tender_estimate_versions', `tender_id = '${T3}' and estimate_name = 'Гонка'`), '1')
    })

    it('КП загружают во время замены: замена ждёт его и оставляет прежнюю версию с КП', async () => {
      const base = current(T3, 'Гонка')
      const kp = runAsync(ctx().port(), `begin;
        insert into public.tender_counterparty_proposals (tender_id, counterparty_id, estimate_item_id, unit_price_works)
          select '${T3}', '${CP1}', id, 10 from public.tender_estimate_items where version_id = '${base.id}' and row_number = 1;
        select pg_sleep(1.5);
        commit;`)
      await sleep(400)
      const r = await runAsync(ctx().port(), ctx().script(editor, replace(editor, T3, 'Гонка', rows(['После КП']), base.id)))
      const k = await kp
      assert.equal(k.ok, true, k.message)
      assert.equal(r.ok, true, r.message)
      const res = JSON.parse(r.out.split('\n').pop())
      assert.deepEqual([res.previous_kept, res.kp_counterparties, res.seq], [true, 1, 2])
      assert.equal(kpOn(T3).length, 1, 'КП не ушло каскадом')
      assert.deepEqual(kpOn(T3).map((x) => x.current), [false])
    })
  })

  describe('проверки состава и источника', () => {
    it('название, источник, выпуск, состав, номера строк, тендер — отказ с понятным текстом; ничего не меняется', () => {
      const cur = current(T1, 'ВК')
      const before = [count('tender_estimate_items'), count('tender_estimate_versions'), count('tender_audit_log')]
      const cases = [
        [replace(editor, T1, '', rows(['x']), null), '22023', /нужно название ВОР/],
        [replace(editor, T1, '   ', rows(['x']), null), '22023', /нужно название ВОР/],
        [replace(editor, T1, 'ВК', rows(['x']), cur.id, ", 'estimat_release'"), '22023', /только из файла Excel/],
        [replace(editor, T1, 'ВК', rows(['x']), cur.id, `, 'manual_import', '${OBJ}'`), '22023', /только из файла Excel/],
        [`select public.tender_estimate_replace('${T1}', 'ВК', '{"a": 1}'::jsonb, '${cur.id}')`, '22023', /нужен список строк ВОР/],
        [`select public.tender_estimate_replace('${T1}', 'ВК', '[1, 2]'::jsonb, '${cur.id}')`, '22023', /объект с полями/],
        [`select public.tender_estimate_replace('${T1}', 'ВК', '[{"cost_name": "без номера"}]'::jsonb, '${cur.id}')`, '22023', /нужен номер/],
        [replace(editor, T1, 'ВК', [...rows(['a', 'b']), ...rows(['c'])], cur.id), '22023', /номера строк ВОР повторяются/],
        [replace(editor, '00000000-0000-4000-8000-00000000c7ff', 'ВК', rows(['x']), null), 'P0002', /Тендер не найден/],
      ]
      for (const [text, code, re] of cases) {
        const r = ctx().tryAs(editor, text)
        assert.deepEqual([r.ok, r.code], [false, code], text.slice(0, 120))
        assert.match(r.message, re, text.slice(0, 120))
      }
      // Слишком длинный код — отказ базы (varchar(50)), ничего не записано.
      const long = ctx().tryAs(editor, replace(editor, T1, 'ВК', [{ ...rows(['x'])[0], code: 'К'.repeat(51) }], cur.id))
      assert.deepEqual([long.ok, long.code], [false, '22001'])
      assert.deepEqual([count('tender_estimate_items'), count('tender_estimate_versions'), count('tender_audit_log')], before)
      assert.equal(current(T1, 'ВК').id, cur.id)
    })
  })

  describe('права', () => {
    it('правка «Тендеров» и администратор меняют ВОР; просмотр, «Тендеры на материалы», без разделов, подрядчик, заблокированный, чужая учётка, без входа — 42501', () => {
      const adm = call(U.admin, T3, 'Админ', rows(['a']), null)
      assert.equal(adm.seq, 1)
      const cur = current(T3, 'Админ')
      for (const uid of [U.view, U.materials, U.none, U.contractor, U.blocked, U.stranger]) {
        const r = attempt(uid, T3, 'Админ', rows(['чужое']), cur.id)
        assert.deepEqual([r.ok, r.code], [false, '42501'], uid)
        assert.match(r.message, /правкой раздела «Тендеры»/, uid)
      }
      const anon = ctx().tryAs(null, replace(null, T3, 'Админ', rows(['x']), cur.id))
      assert.deepEqual([anon.ok, anon.code], [false, '42501'])
      assert.equal(current(T3, 'Админ').id, cur.id, 'отказы ничего не изменили')
    })

    it('редактор объекта A не заменяет имеющуюся или новую ВОР объекта B; прежнее КП и версия неизменны',()=>{
      const objectB='00000000-0000-4000-8000-00000000b709',a='00000000-0000-4000-8000-00000000c709',b='00000000-0000-4000-8000-00000000c710'
      ctx().internal(`insert into public.objects(id,name,address) values ('${objectB}','Объект B','Москва');
        insert into public.tenders(id,work_description,object_id,status) values
          ('${a}','A','${OBJ}','Идет тендерная процедура'),('${b}','B','${objectB}','Идет тендерная процедура');
        update public.user_roles set object_ids=array['${OBJ}']::uuid[] where user_id in ('${U.tender}','${U.admin}')`)
      try{
        const initial=call(U.admin,b,'B',rows(['Старый состав B']),null)
        ctx().internal(`insert into public.tender_counterparty_proposals(tender_id,counterparty_id,estimate_item_id,unit_price_works,total_works)
          select '${b}','${CP1}',id,7,70 from public.tender_estimate_items where version_id='${initial.version_id}'`)
        const old=kpOn(b),v=current(b,'B')
        assert.equal(old.length,1)
        assert.equal(call(U.tender,a,'A',rows(['Своя ВОР']),null).rows,1)
        for(const [name,expected] of [['B',v.id],['Новая B',null]]){
          const denied=attempt(U.tender,b,name,rows(['Чужая ВОР']),expected)
          assert.deepEqual([denied.ok,denied.code],[false,'42501'])
          assert.match(denied.message,/нет доступа к объекту тендера/)
        }
        assert.deepEqual(current(b,'B'),v);assert.deepEqual(kpOn(b),old);assert.equal(current(b,'Новая B'),null)
        assert.equal(call(U.admin,b,'Админ B',rows(['Администратор']),null).rows,1,'администратор не ограничен привязкой')
        ctx().internal(`update public.user_roles set object_ids='{}'::uuid[] where user_id='${U.tender}'`)
        assert.equal(call(U.tender,b,'Без привязки B',rows(['Без привязки']),null).rows,1)
      }finally{
        ctx().internal(`update public.user_roles set object_ids='{}'::uuid[] where user_id in ('${U.tender}','${U.admin}');
          delete from public.tenders where id in ('${a}','${b}');delete from public.objects where id='${objectB}'`)
      }
    })

    it('таблицу версий читают просмотр «Тендеров» и «Тендеров на материалы»; без разделов, подрядчик, заблокированный, чужая учётка — ничего; записи нет ни у кого', () => {
      const all = count('tender_estimate_versions')
      for (const uid of [U.tender, U.view, U.materials, U.admin]) assert.equal(ctx().as(uid, 'select count(*) from public.tender_estimate_versions'), all, uid)
      for (const uid of [U.none, U.contractor, U.blocked, U.stranger]) assert.equal(ctx().as(uid, 'select count(*) from public.tender_estimate_versions'), '0', uid)
      for (const uid of [U.tender, U.admin]) {
        const ins = ctx().tryAs(uid, `insert into public.tender_estimate_versions (tender_id, estimate_name, seq, source) values ('${T3}', 'Прямо', 1, 'manual_import')`)
        assert.equal(ins.ok, false, uid)
        assert.match(ins.message, /row-level security|permission denied/, uid)
        // Supabase — выдачи нет (permission denied); Яндекс — выдача учётке есть, правила удаления нет (ни одной строки).
        const del = ctx().tryAs(uid, `with d as (delete from public.tender_estimate_versions returning 1) select count(*) from d`)
        assert.ok(del.ok ? del.out.split('\n').pop() === '0' : /permission denied/.test(del.message), `${uid}: ${del.out || del.message}`)
      }
      if (ctx().kind === 'yandex') {
        assert.equal(ctx().as(U.tender, 'select count(*) from public.tender_estimate_versions', 'anon'), '0', 'роль из токена — anon')
      } else {
        assert.match(ctx().tryAs(U.tender, 'select count(*) from public.tender_estimate_versions', 'anon').message, /permission denied/)
      }
    })
  })

  describe('сторож строк ВОР', () => {
    it('прежний клиент после миграции (удалить строки ВОР, вставить новые) — отказ на удалении, строки и КП на месте', () => {
      const before = [count('tender_estimate_items'), count('tender_counterparty_proposals')]
      const del = ctx().tryAs(editor, `delete from public.tender_estimate_items where tender_id = '${T1}' and estimate_name = 'ОВ'`)
      assert.deepEqual([del.ok, del.code, del.hint], [false, '42501', 'tender_estimate_replace'])
      assert.match(del.message, /удаляются только заменой или удалением ВОР целиком — обновите страницу/)
      const ins = ctx().tryAs(editor, `insert into public.tender_estimate_items (tender_id, estimate_name, row_number, cost_name, version_id)
        values ('${T1}', 'ВК', 99, 'Прямо', '${current(T1, 'ВК').id}')`)
      assert.deepEqual([ins.ok, ins.code, ins.hint], [false, '42501', 'tender_estimate_replace'])
      const noVersion = ctx().tryAs(editor, `insert into public.tender_estimate_items (tender_id, estimate_name, row_number, cost_name)
        values ('${T1}', 'Новый', 1, 'Прямо')`)
      assert.equal(noVersion.ok, false)
      assert.deepEqual([count('tender_estimate_items'), count('tender_counterparty_proposals')], before)
    })

    it('версию, отметку, тендер и ВОР строки не меняет никто, кроме функции (и служебная операция); содержимое строки — можно', () => {
      const id = ctx().sql(`select id from public.tender_estimate_items where version_id = '${current(T1, 'ВК').id}' and row_number = 1`)
      for (const set of [`superseded_at = now()`, `version_id = '${state.ovV3}'`, `estimate_name = 'Другой'`, `tender_id = '${T3}'`, `source_item_id = '${OBJ}'`]) {
        for (const run of [(t) => ctx().tryAs(editor, t), (t) => runVerbose(ctx().port(), t)]) {
          const r = run(`update public.tender_estimate_items set ${set} where id = '${id}'`)
          assert.deepEqual([r.ok, r.code, r.hint], [false, '42501', 'tender_estimate_replace'], set)
        }
      }
      ctx().sql(`update public.tender_estimate_items set calculation_note = 'уточнено' where id = '${id}'`)
      assert.equal(ctx().sql(`select calculation_note from public.tender_estimate_items where id = '${id}'`), 'уточнено')
      // Служебное удаление строки ВОР напрямую — тоже отказ: состав меняет только функция.
      const svc = runVerbose(ctx().port(), `delete from public.tender_estimate_items where id = '${id}'`)
      assert.deepEqual([svc.ok, svc.hint], [false, 'tender_estimate_replace'])
    })

    it('удаление тендера уносит версии, строки (текущие и прежние) и КП', () => {
      call(editor, T2, 'Основная смета', rows(['Кровля 2']), current(T2, 'Основная смета').id)
      assert.ok(Number(count('tender_estimate_items', `tender_id = '${T2}' and superseded_at is not null`)) > 0, 'у T2 есть прежняя версия с КП')
      ctx().sql(`delete from public.tenders where id = '${T2}'`)
      assert.deepEqual([count('tender_estimate_items', `tender_id = '${T2}'`), count('tender_estimate_versions', `tender_id = '${T2}'`),
        count('tender_counterparty_proposals', `tender_id = '${T2}'`)], ['0', '0', '0'])
    })
  })

  describe('целостность после всех сценариев', () => {
    it('проверка базы — все OK; у каждой пары одна текущая версия; строки и отметки сходятся с версиями', () => {
      const out = ctx().check()
      assert.doesNotMatch(out, /^FAIL/m, out)
      assert.equal(ctx().sql(`select count(*) from (select tender_id, estimate_name from public.tender_estimate_versions where superseded_at is null
        group by 1, 2 having count(*) > 1) x`), '0')
    })
  })
}

// ── Подготовка баз ────────────────────────────────────────────────────────────────────────────────────
function prepareSnapshot() {
  const db = startSnapshot()
  for (const m of appliedAfter()) psqlAt(db.port, null, { file: file('supabase', 'migrations', m) })
  for (const m of candidateMigrations()) {
    psqlAt(db.port, null, { file: path.join(ROOT, m.includes('/') ? m : path.join('supabase', 'migrations', m)) })
  }
  return db
}

// Без osp_can миграция не применяется и ничего не оставляет; osp_can вернули — применяется.
function prerequisite(db, migration) {
  psqlAt(db.port, 'alter function public.osp_can(text, text) rename to osp_can_away')
  try {
    const r = runVerbose(db.port, `\\i ${migration}`)
    assert.equal(r.ok, false, 'миграция не должна применяться')
    assert.equal(r.code, '42883')
    assert.match(r.message, /Версии ВОР требуют osp_can/)
    assert.equal(psqlAt(db.port, `select count(*) from pg_class where relname = 'tender_estimate_versions'`), '0', 'таблицы нет')
    assert.equal(psqlAt(db.port, `select count(*) from pg_attribute where attrelid = 'public.tender_estimate_items'::regclass and attname = 'version_id'`), '0', 'столбца нет')
  } finally {
    psqlAt(db.port, 'alter function public.osp_can_away(text, text) rename to osp_can')
  }
}

const ITEMS_DIGEST = `select md5(string_agg(id::text || coalesce(updated_at::text, '') || cost_name || coalesce(work_volume::text, ''), ',' order by id))
  from public.tender_estimate_items`

// Вошедший: claims с sub (или без него — «без входа») и роль.
const claims = (uid, role) => JSON.stringify(uid ? { sub: uid, role } : { role })

// После отката: прежний клиент пишет строки ВОР по-старому, затем миграция ложится снова.
function rollbackScenario(ctx, { closed }) {
  it('откат: сторожа и функции нет, версия у строки необязательна, версии закрыты; данные на месте; повтор безопасен', () => {
    const counts = ['tender_estimate_items', 'tender_estimate_versions', 'tender_counterparty_proposals'].map((t) => ctx().sql(`select count(*) from public.${t}`))
    psqlAt(ctx().port(), null, { file: ROLLBACK })
    psqlAt(ctx().port(), null, { file: ROLLBACK })
    assert.deepEqual(['tender_estimate_items', 'tender_estimate_versions', 'tender_counterparty_proposals'].map((t) => ctx().sql(`select count(*) from public.${t}`)), counts)
    assert.equal(ctx().sql(`select count(*) from pg_proc where proname in ('tender_estimate_items_guard', 'tender_estimate_replace')`), '0')
    assert.equal(ctx().sql(`select count(*) from pg_trigger where tgname = 'tender_estimate_items_guard'`), '0')
    assert.equal(ctx().sql(`select attnotnull::text from pg_attribute where attrelid = 'public.tender_estimate_items'::regclass and attname = 'version_id'`), 'false')
    closed()
    assert.match(ctx().check(), /^FAIL /m)
  })

  it('после отката прежний клиент пишет по-старому (удалить строки ВОР + вставить); миграция ложится снова: пустые версии убраны, новые строки — в версию', () => {
    // «ВК» T1 — удалить и вставить заново без версии; «Основная смета» T1 — новый ВОР без версии.
    ctx().as(U.tender, `delete from public.tender_estimate_items where tender_id = '${T1}' and estimate_name = 'ВК'`)
    ctx().as(U.tender, `insert into public.tender_estimate_items (tender_id, estimate_name, row_number, cost_name) values
      ('${T1}', 'ВК', 1, 'После отката 1'), ('${T1}', 'ВК', 2, 'После отката 2'), ('${T1}', 'Основная смета', 1, 'После отката')`)
    const emptyBefore = ctx().sql(`select count(*) from public.tender_estimate_versions v where not exists
      (select 1 from public.tender_estimate_items i where i.version_id = v.id)`)
    assert.equal(emptyBefore, '1', 'версия «ВК» опустела')
    ctx().apply()
    assert.doesNotMatch(ctx().check(), /^FAIL/m)
    const vk = JSON.parse(ctx().sql(`select json_agg(json_build_object('seq', seq, 'source', source, 'rows', rows_count, 'current', superseded_at is null))
      from public.tender_estimate_versions where tender_id = '${T1}' and estimate_name = 'ВК'`))
    assert.deepEqual(vk, [{ seq: 1, source: 'legacy', rows: 2, current: true }])
    assert.equal(ctx().sql(`select count(*) from public.tender_estimate_versions where tender_id = '${T1}' and estimate_name = 'Основная смета'`), '1')
    // Прежние версии с КП пережили откат: «ОВ» — № 1 и № 2 прежние, № 3 текущая.
    assert.equal(ctx().sql(`select string_agg(seq || ':' || (superseded_at is null)::text, ',' order by seq) from public.tender_estimate_versions
      where tender_id = '${T1}' and estimate_name = 'ОВ'`), '1:false,2:false,3:true')
    // Функция снова работает.
    const v = ctx().sql(`select id from public.tender_estimate_versions where tender_id = '${T1}' and estimate_name = 'ВК'`)
    const r = JSON.parse(ctx().as(U.tender, `select public.tender_estimate_replace('${T1}', 'ВК', ${jlit(rows(['Снова']))}, '${v}')`))
    assert.equal(r.rows, 1)
  })
}

describe('Версии ВОР: база (Supabase)', { skip, timeout: 1800000 }, () => {
  let db
  let checkBefore = ''
  const state = {}
  const sql = (text) => psqlAt(db.port, text)
  const script = (uid, text, role = 'authenticated') => `begin;
    set local "request.jwt.claims" = '${claims(uid, role)}';
    set local role ${role};
    ${text};
    commit;`
  const as = (uid, text, role) => psqlAt(db.port, script(uid, text, role))
  const tryAs = (uid, text, role) => runVerbose(db.port, script(uid, text, role))
  const check = () => psqlAt(db.port, null, { file: CHECK })
  const apply = () => psqlAt(db.port, null, { file: MIGRATION })
  const lines = (out) => out.split('\n').filter((l) => /^(OK|FAIL) /.test(l))
  const ctx = () => ({ kind: 'supabase', sql, as, tryAs, script, internal: sql, check, apply, port: () => db.port })

  before(() => {
    db = prepareSnapshot()
    sql(SEED)
    state.itemsBefore = sql(ITEMS_DIGEST)
    checkBefore = check()
    prerequisite(db, MIGRATION)
    apply()
    apply()
  })
  after(() => db?.stop())

  it('проверка для прода до миграции — FAIL, а не ошибка; после — все OK', () => {
    assert.equal(lines(checkBefore).length, 9, checkBefore)
    assert.equal(checkBefore.split('\n').filter(Boolean).length, 9, 'только строки OK / FAIL')
    assert.match(checkBefore, /^FAIL /m)
    const out = check()
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(lines(out).length, 9)
  })

  it('Supabase: гость и «вошедший» получают только то, что выдано', () => {
    assert.equal(sql(`select has_table_privilege('anon', 'public.tender_estimate_versions', 'select')::text`), 'false')
    assert.equal(sql(`select has_table_privilege('authenticated', 'public.tender_estimate_versions', 'insert,update,delete')::text`), 'false')
    assert.equal(sql(`select has_function_privilege('anon', 'public.tender_estimate_replace(uuid, text, jsonb, uuid, text, uuid, uuid)', 'execute')::text`), 'false')
    assert.equal(sql(`select has_function_privilege('authenticated', 'public.tender_estimate_replace(uuid, text, jsonb, uuid, text, uuid, uuid)', 'execute')::text`), 'true')
    assert.equal(sql(`select string_agg(roles::text, ',') from pg_policies where tablename = 'tender_estimate_versions'`), '{authenticated}')
  })

  scenarios(ctx, state)

  rollbackScenario(ctx, {
    closed: () => assert.match(tryAs(U.tender, 'select count(*) from public.tender_estimate_versions').message, /permission denied/),
  })
})

// Ограничение этого блока — как в tests/supply/work-rates-db.test.mjs: Яндекс-вариант применяется суперпользователем слепка с заготовкой
// osp_private и osp_meta, запросы вошедшего — под учёткой без прав суперпользователя (est_probe), владелец таблиц — суперпользователь.
// Живую проверку FORCE RLS на владельца и migrate.sh с проверкой прав выполняет tests/db/yandex-migrations.test.mjs (нужна копия прода).
describe('Версии ВОР: база Яндекса (одна учётка, правила FORCE RLS)', { skip, timeout: 1800000 }, () => {
  let db
  let checkBefore = ''
  const state = {}
  const sql = (text) => psqlAt(db.port, text)
  const internal = (text) => psqlAt(db.port, `begin; set local application_name = 'osp:internal'; ${text}; commit;`)
  const script = (uid, text, role = 'authenticated') => `begin;
    set local application_name = 'osp-api';
    set local "request.jwt.claims" = '${claims(uid, role)}';
    set local role est_probe;
    ${text};
    commit;`
  const as = (uid, text, role) => psqlAt(db.port, script(uid, text, role))
  const tryAs = (uid, text, role) => runVerbose(db.port, script(uid, text, role))
  const check = () => internal(read(YANDEX_CHECK).replace(/;\s*$/, ''))
  const apply = () => psqlAt(db.port, null, { file: YANDEX })
  const lines = (out) => out.split('\n').filter((l) => /^(OK|FAIL) /.test(l))
  const ctx = () => ({ kind: 'yandex', sql, as, tryAs, script, internal, check, apply, port: () => db.port })

  before(() => {
    db = prepareSnapshot()
    psqlAt(db.port, `
      CREATE SCHEMA IF NOT EXISTS osp_private;
      CREATE SCHEMA IF NOT EXISTS osp_meta;
      CREATE TABLE IF NOT EXISTS osp_meta.policy_roles (schema_name text NOT NULL, table_name text NOT NULL, policy_name text NOT NULL, roles text[] NOT NULL,
        PRIMARY KEY (schema_name, table_name, policy_name));
      CREATE OR REPLACE FUNCTION osp_private.bypass() RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' OR coalesce(auth.role(), '') = 'service_role' $$;
      CREATE OR REPLACE FUNCTION osp_private.role_in(VARIADIC p_roles text[]) RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(nullif(auth.role(), ''), 'anon') = ANY (p_roles) $$;`)
    const scopeSql=read(file('migration','yandex','20270120_object_scope_files.sql'))
    const scopeStart=scopeSql.indexOf('CREATE OR REPLACE FUNCTION public.osp_object_scope()')
    sql("ALTER TABLE public.roles ADD COLUMN IF NOT EXISTS object_scoped boolean NOT NULL DEFAULT false; "+scopeSql.slice(scopeStart,scopeSql.indexOf('$$;',scopeStart)+3))
    sql(SEED)
    state.itemsBefore = sql(ITEMS_DIGEST)
    checkBefore = psqlAt(db.port, null, { file: YANDEX_CHECK })
    prerequisite(db, YANDEX)
    apply()
    apply()
    // Учётка без прав суперпользователя; наследует выдачи роли authenticated (строки ВОР, КП, osp_can), как учётка портала.
    psqlAt(db.port, `
      CREATE ROLE est_probe NOLOGIN IN ROLE authenticated;
      GRANT USAGE ON SCHEMA public, auth, osp_private TO est_probe;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.tender_estimate_versions, public.tender_estimate_items TO est_probe;`)
  })
  after(() => db?.stop())

  it('.check.sql до миграции — FAIL, а не ошибка; после — все OK', () => {
    assert.equal(lines(checkBefore).length, 9, checkBefore)
    assert.equal(checkBefore.split('\n').filter(Boolean).length, 9, 'только строки OK / FAIL')
    assert.match(checkBefore, /^FAIL /m)
    const out = check()
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(lines(out).length, 9)
  })

  it('правила проверки прав под одну учётку: FORCE RLS, пропуск, обёртка политики, запись о ролях, отметка функций', () => {
    assert.equal(sql(`select (relrowsecurity and relforcerowsecurity)::text from pg_class where oid = 'public.tender_estimate_versions'::regclass`), 'true')
    assert.equal(sql(`select count(*) from pg_policies where tablename = 'tender_estimate_versions' and policyname = 'osp_internal'`), '1')
    const qual = sql(`select regexp_replace(pg_get_expr(polqual, polrelid), '\\s+', ' ', 'g') from pg_policy
      where polrelid = 'public.tender_estimate_versions'::regclass and polname = 'estimate_versions_read'`)
    assert.match(qual, /^ ?CASE WHEN \( SELECT osp_private\.bypass\(\) AS bypass\) THEN true ELSE \(\( SELECT osp_private\.role_in\(/)
    assert.equal(sql(`select count(*) from osp_meta.policy_roles where table_name = 'tender_estimate_versions'`), '1')
    assert.equal(sql(`select string_agg(proname || ':' || prosecdef::text || ':' || (coalesce(proconfig::text, '') ~ 'application_name=osp:internal')::text, ',' order by proname)
      from pg_proc where proname in ('tender_estimate_items_guard', 'tender_estimate_replace')`),
      'tender_estimate_items_guard:true:true,tender_estimate_replace:true:true')
  })

  scenarios(ctx, state)

  rollbackScenario(ctx, {
    closed: () => {
      assert.equal(as(U.tender, 'select count(*) from public.tender_estimate_versions'), '0', 'вошедшему закрыто')
      assert.notEqual(internal('select count(*) from public.tender_estimate_versions'), '0', 'служебная операция читает')
      assert.equal(sql(`select count(*) from osp_meta.policy_roles where table_name = 'tender_estimate_versions'`), '0')
    },
  })
})
