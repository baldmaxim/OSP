// Цены работ СУ-10 по позициям ВОР тендера (миграция 20270315_tender_work_rates, обе базы; экран тендера, «План затрат» → «Работы»)
// на слепке схемы прода с миграциями-кандидатами снабжения (Docker): расчёт цены и суммы в базе, журнал, комментарий и документ
// позиции, права, каскад, проверка для прода, откат. Один и тот же набор сценариев идёт на двух вариантах:
//   • Supabase — supabase/migrations: политики TO authenticated, роль authenticated без прав суперпользователя;
//   • Яндекс — migration/yandex: на слепок накатывается заготовка закрытой схемы базы Яндекса (osp_private.bypass / role_in,
//     osp_meta.policy_roles), правила FORCE RLS и политика osp_internal; запросы идут под учёткой без прав суперпользователя, как
//     через шлюз. Настоящий migrate.sh с проверкой прав под одну учётку на копии прода здесь не запускается (копии нет).
// Проверяем:
//   • расчёт: сумма → точная цена (сумма × объём даёт введённую сумму), цена → сумма, import, прямая запись цены, отказы, row_version;
//   • ключ позиции: «Монтаж  откосов» = «монтаж откосов», «м2» = «м²»; журнал на вставку, правку и удаление, прямой записи в журнал нет;
//   • права: правка «Тендеров» пишет, просмотр «Тендеров» — только читает, правка «Тендеров на материалы», роль без разделов,
//     подрядчик (даже с правами роли), заблокированный и чужая учётка — ничего (ни записи, ни чтения);
//   • комментарий и документ позиции: длина, адрес, ON DELETE SET NULL у файла, одна строка на позицию;
//   • миграция не применяется без ключей нормализации (supply_norm_name, kp_norm_unit) и ничего не оставляет; повтор безопасен;
//   • проверка для прода до миграции — FAIL, а не ошибка, после — все OK; откат закрывает доступ и оставляет данные; миграция
//     после отката ложится снова.
// Нужны Docker и psql. Люди, тендеры, позиции и цены вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'

const NAME = '20270315_tender_work_rates'
const file = (...p) => path.join(ROOT, ...p)
const MIGRATION = file('supabase', 'migrations', `${NAME}.sql`)
const YANDEX = file('migration', 'yandex', `${NAME}.sql`)
const YANDEX_CHECK = file('migration', 'yandex', `${NAME}.check.sql`)
const CHECK = file('migration', 'backup', 'checks', `${NAME}.sql`)
const ROLLBACK = file('migration', 'rollback', `${NAME}_rollback.sql`)
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (text) => text.replace(/--.*$/gm, '')
const skip = skipReason()

const TABLES = ['tender_work_rates', 'tender_work_rate_log', 'tender_work_position_notes']
const U = {
  admin: '00000000-0000-4000-8000-00000000a501',
  tender: '00000000-0000-4000-8000-00000000a502', // правка «Тендеров»
  view: '00000000-0000-4000-8000-00000000a503', // просмотр «Тендеров»
  materials: '00000000-0000-4000-8000-00000000a504', // правка «Тендеров на материалы», «Тендеров» нет
  none: '00000000-0000-4000-8000-00000000a505', // роль без разделов
  contractor: '00000000-0000-4000-8000-00000000a506', // организация подрядчика; у роли права на «Тендеры» выданы
  blocked: '00000000-0000-4000-8000-00000000a507', // правка «Тендеров», но заблокирован
  stranger: '00000000-0000-4000-8000-00000000a508', // вошёл, строки в user_roles нет
}
const OBJ = '00000000-0000-4000-8000-00000000b501'
const T1 = '00000000-0000-4000-8000-00000000c501'
const T2 = '00000000-0000-4000-8000-00000000c502'
const T3 = '00000000-0000-4000-8000-00000000c503'
const CP = '00000000-0000-4000-8000-00000000d501'
const UNC = '\\\\server\\share\\акт выполненных работ.pdf'

const lit = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
const num = (v) => (v === null || v === undefined ? 'null' : String(v))

const SEED = `
  insert into public.roles (key, label, is_system) values
    ('w_tender', 'Тест: тендерный отдел', false), ('w_view', 'Тест: просмотр тендеров', false),
    ('w_materials', 'Тест: снабжение', false), ('w_none', 'Тест: без разделов', false),
    ('w_contractor', 'Тест: роль подрядчика с правами', false)
  on conflict (key) do nothing;
  insert into public.role_permissions (role, section, can_view, can_edit) values
    ('w_tender', 'tenders', true, true), ('w_view', 'tenders', true, false),
    ('w_materials', 'tenders_materials', true, true), ('w_contractor', 'tenders', true, true);
  insert into public.counterparties (id, name) values ('${CP}', 'ООО Тест цен работ');
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, counterparty_id) values
    ('${U.admin}', 'admin', true, false, 'Админов А. А.', null),
    ('${U.tender}', 'w_tender', true, false, 'Тендеров Т. Т.', null),
    ('${U.view}', 'w_view', true, false, 'Смотров С. С.', null),
    ('${U.materials}', 'w_materials', true, false, 'Снабженцев С. С.', null),
    ('${U.none}', 'w_none', true, false, 'Безразделов Б. Б.', null),
    ('${U.contractor}', 'w_contractor', true, false, 'Подрядов П. П.', '${CP}'),
    ('${U.blocked}', 'w_tender', false, true, 'Блокиров Б. Б.', null);
  insert into public.objects (id, name, address) values ('${OBJ}', 'ЖК Цены работ', 'Москва');
  insert into public.tenders (id, work_description, object_id, status) values
    ('${T1}', 'Отделка фасада', '${OBJ}', 'Идет тендерная процедура'),
    ('${T2}', 'Кровля', '${OBJ}', 'Идет тендерная процедура'),
    ('${T3}', 'Благоустройство', '${OBJ}', 'Идет тендерная процедура');`

// Столбцы строки цены как текст: числа не теряют знаков при разборе JSON.
const RATE = `json_build_object('id', id, 'tender', tender_id, 'est', estimate_name, 'name', work_name, 'unit', unit, 'wkey', work_key, 'ukey', unit_key,
  'input', price_input, 'value', input_value::text, 'volume', volume_at_input::text, 'price', work_price::text, 'exact', work_price_exact::text,
  'total', work_total::text, 'ver', row_version, 'by', updated_by)`
const NOTE = `json_build_object('id', id, 'tender', tender_id, 'name', work_name, 'unit', unit, 'wkey', work_key, 'ukey', unit_key, 'comment', comment,
  'url', url, 'doc', s3_document_id, 'ver', row_version, 'by', updated_by)`
const LOG = `json_build_object('op', op, 'est', estimate_name, 'name', work_name, 'oldPrice', old_price::text,
  'newPrice', new_price::text, 'oldExact', old_price_exact::text, 'newExact', new_price_exact::text, 'oldTotal', old_total::text,
  'newTotal', new_total::text, 'oldInput', old_input, 'newInput', new_input, 'by', changed_by, 'byName', changed_by_name)`

// psql с подробной ошибкой (код SQLSTATE и подсказка): для отказов расчёта.
function runVerbose(port, script) {
  const res = spawnSync('psql', ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    input: `\\set VERBOSITY verbose\nSET client_min_messages = warning;\n${script}\n`, encoding: 'utf8', env: { ...process.env, PGPASSWORD: '', PGSSLMODE: 'disable' } })
  const m = (res.stderr || '').match(/ERROR:\s+(?:([0-9A-Z]{5}):\s+)?(.*)/)
  return { ok: res.status === 0, out: res.stdout.trim(), code: m?.[1] || null, message: (m?.[2] || '').trim(), hint: (res.stderr || '').match(/^HINT:\s+(.*)$/m)?.[1] || null }
}

const files = () => ({ MIGRATION, YANDEX, YANDEX_CHECK, CHECK, ROLLBACK })

// ── Файлы, шлюз, права на файлы (Docker не нужен) ─────────────────────────────────────────────────────
describe('Цены работ: файлы миграции, проверок, отката, шлюз и список кандидатов', () => {
  it('файлы миграции, проверок и отката есть в обеих ветках', () => {
    for (const [name, f] of Object.entries(files())) assert.ok(fs.existsSync(f), `${name}: ${f}`)
  })

  it('миграция Яндекса: только SQL (без BEGIN/COMMIT, команд psql, CONCURRENTLY и ролей Supabase); все SECURITY DEFINER — с отметкой osp:internal', () => {
    const code = stripComments(read(YANDEX))
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback|start\s+transaction|savepoint)\s*(transaction|work)?\s*;/im)
    assert.doesNotMatch(code, /^\s*\\/m)
    assert.doesNotMatch(code, /concurrently/i)
    assert.doesNotMatch(code, /\b(to|from)\s+(public\s*,\s*)?(anon|authenticated|service_role)\b/i)
    const chunks = read(YANDEX).split(/^(?=CREATE OR REPLACE FUNCTION )/m).filter((c) => c.startsWith('CREATE OR REPLACE FUNCTION '))
    assert.equal(chunks.length, 4)
    for (const text of chunks) {
      const header = text.slice(0, text.indexOf('AS $$'))
      assert.equal(/application_name = 'osp:internal'/.test(header), /SECURITY DEFINER/.test(header), header.split('\n')[0])
      assert.match(header, /SET search_path = public, pg_temp/)
    }
    // Каждая политика (кроме osp_internal) — с обёрткой пропуска и ролью из токена, у каждой таблицы — FORCE RLS и пропуск.
    for (const t of TABLES) {
      assert.match(code, new RegExp(`ALTER TABLE public\\.${t} FORCE ROW LEVEL SECURITY;`), t)
      assert.match(code, new RegExp(`CREATE POLICY osp_internal ON public\\.${t} FOR ALL TO PUBLIC`), t)
    }
    const policies = [...code.matchAll(/CREATE POLICY (\w+) ON public\.(\w+)[\s\S]*?;/g)].filter((m) => m[1] !== 'osp_internal')
    assert.equal(policies.length, 9)
    for (const [text, name] of policies) {
      assert.match(text, /CASE WHEN \(SELECT osp_private\.bypass\(\)\) THEN true/, name)
      assert.match(text, /osp_private\.role_in\('authenticated'\)/, name)
    }
    // Требует ключи нормализации и падает до первого изменения.
    assert.match(code, /IF to_regprocedure\('public\.supply_norm_name\(text\)'\) IS NULL OR to_regprocedure\('public\.kp_norm_unit\(text\)'\) IS NULL THEN/)
    assert.ok(code.indexOf('to_regprocedure') < code.indexOf('CREATE TABLE'), 'проверка ключей — раньше создания таблиц')
  })

  it('проверки только читают каталог; откат не удаляет таблицы и данные', () => {
    for (const f of [CHECK, YANDEX_CHECK]) {
      const code = stripComments(read(f)).replace(/'(?:[^']|'')*'/g, "''").toLowerCase()
      assert.doesNotMatch(code, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke)\b/, f)
    }
    const rb = stripComments(read(ROLLBACK))
    assert.doesNotMatch(rb, /DROP TABLE|TRUNCATE|ALTER TABLE|DELETE FROM public\./i)
    for (const p of ['work_rates_read', 'work_rates_insert', 'work_rates_update', 'work_rates_delete', 'work_notes_read', 'work_notes_insert',
      'work_notes_update', 'work_notes_delete', 'work_rate_log_read']) assert.match(rb, new RegExp(`DROP POLICY IF EXISTS ${p} ON`), p)
    for (const f of ['tender_work_rates_compute', 'tender_work_rate_log_write', 'tender_work_position_notes_touch', 'tender_work_can_edit']) {
      assert.match(rb, new RegExp(`DROP FUNCTION IF EXISTS public\\.${f}\\(\\);`), f)
    }
  })

  it('шлюз: три таблицы — ровно те операции и правила; функция права в список не входит; подрядчику ничего', () => {
    const dir = file('server', 'osp-api', 'src', 'data')
    const json = (n) => JSON.parse(read(path.join(dir, n)))
    const allow = json('allow.json')
    const sections = json('db-sections.json')
    assert.deepEqual(allow.tables.tender_work_rates, { authenticated: ['delete', 'insert', 'select', 'update'] })
    assert.deepEqual(allow.tables.tender_work_position_notes, { authenticated: ['delete', 'insert', 'select', 'update'] })
    assert.deepEqual(allow.tables.tender_work_rate_log, { authenticated: ['select'] }, 'журнал — только чтение')
    const VIEW = [{ any: [['tenders', 'view']] }]
    const EDIT = [{ any: [['tenders', 'edit']] }]
    for (const t of ['tender_work_rates', 'tender_work_position_notes']) {
      assert.deepEqual([sections.tables[t].read, sections.tables[t].select, sections.tables[t].insert, sections.tables[t].update, sections.tables[t].delete],
        ['sensitive', VIEW, EDIT, EDIT, EDIT], t)
      assert.match(sections.tables[t].why, /WorkPricingPanel/)
    }
    assert.deepEqual(sections.tables.tender_work_rate_log, { read: 'sensitive', select: VIEW, why: sections.tables.tender_work_rate_log.why })
    assert.match(sections.tables.tender_work_rate_log.why, /WorkPricingPanel/)
    assert.equal(allow.rpc.tender_work_can_edit, undefined, 'интерфейс функцию не вызывает — в список шлюза она не входит')
    assert.equal(sections.rpc.tender_work_can_edit, undefined)
    for (const n of ['allow-contractor.json', 'allow-self-contractor.json']) assert.doesNotMatch(read(path.join(dir, n)), /tender_work/, `${n}: подрядчику цены работ не открываются`)
    // Строки osp:allow миграции Яндекса совпадают со списком шлюза.
    const annotated = [...read(YANDEX).matchAll(/^-- osp:allow (table|rpc) (\w+) (.*)$/gm)].map((m) => `${m[1]} ${m[2]} ${m[3]}`).sort()
    assert.deepEqual(annotated, [
      'table tender_work_position_notes authenticated=select,insert,update,delete',
      'table tender_work_rate_log authenticated=select',
      'table tender_work_rates authenticated=select,insert,update,delete'])
  })

  it('прежний портал не трогаем: новые файлы Supabase в списке миграций-кандидатов не значатся', () => {
    const text = read(file('tests', 'db', 'baseline', 'candidate-migrations.txt'))
    assert.doesNotMatch(text, /20270314|20270315|tender_work|tender_docs_section/)
  })

  it('файлы тендера: загрузка и удаление work_doc — только правка «Тендеров», скачивание — просмотр «Тендеров» (владелец tenders и карточка tender_docs)', () => {
    const src = read(file('server', 'osp-api', 'src', 'routes', 's3Presign.js'))
    assert.match(src, /tenders: \{\s*work_doc: \[\['tenders', 'edit'\]\],\s*\},/)
    assert.match(src, /tender_docs: \{\s*work_doc: \[\['tenders', 'edit'\]\],\s*\},/)
    assert.match(src, /CATEGORY_READ_RULES = \{\s*tenders: \{ work_doc: \[\['tenders', 'view'\]\] \},\s*tender_docs: \{ work_doc: \[\['tenders', 'view'\]\] \},\s*\}/)
  })

  it('откат: запись migrate.sh в osp_meta.schema_migrations остаётся — в шапке указано, как её удалить для повторной выкладки', () => {
    for (const [name, rollback] of [['20270314_tender_docs_section', file('migration', 'rollback', '20270314_tender_docs_section_rollback.sql')], [NAME, ROLLBACK]]) {
      const head = read(rollback).split('\nBEGIN;')[0]
      assert.match(head, /ОСТАЁТСЯ/, name)
      assert.ok(head.includes(`--   delete from osp_meta.schema_migrations where name = '${name}';`), name)
      assert.doesNotMatch(stripComments(read(rollback)), /schema_migrations/, `${name}: сам откат строку не трогает`)
    }
  })
})

// ── Общий набор сценариев для двух вариантов базы ─────────────────────────────────────────────────────
// ctx(): { sql — служебная операция без токена (владелец); as(uid, text[, role]) — от имени вошедшего без прав суперпользователя;
// internal — служебная операция под учёткой портала; kind }.
function scenarios(ctx) {
  const S = {} // состояние сценариев: идентификаторы
  const ins = (run, f) => JSON.parse(run(`with i as (insert into public.tender_work_rates
      (tender_id, estimate_name, work_name, unit, price_input, input_value, volume_at_input, work_price)
    values ('${f.tender ?? T1}', ${lit(f.est ?? 'Основная смета')}, ${lit(f.name)}, ${lit(f.unit === undefined ? 'м2' : f.unit)},
      ${lit(f.input)}, ${num(f.value)}, ${num(f.volume)}, ${num(f.price)}) returning *) select ${RATE} from i`))
  const rateBy = (where) => JSON.parse(ctx().sql(`select ${RATE} from public.tender_work_rates where ${where}`))
  const upd = (run, id, set) => JSON.parse(run(`with u as (update public.tender_work_rates set ${set} where id = '${id}' returning *) select ${RATE} from u`))
  const logOf = (rateId) => JSON.parse(ctx().sql(`select coalesce(json_agg(${LOG} order by id), '[]'::json) from public.tender_work_rate_log where rate_id = '${rateId}'`))
  const noteBy = (where) => JSON.parse(ctx().sql(`select ${NOTE} from public.tender_work_position_notes where ${where}`) || 'null')
  const noteUpsert = (run, tender, name, unit, { comment = null, url = null, doc = null } = {}) => run(`insert into public.tender_work_position_notes
      (tender_id, work_name, unit, comment, url, s3_document_id) values ('${tender}', ${lit(name)}, ${lit(unit)}, ${lit(comment)}, ${lit(url)}, ${lit(doc)})
    on conflict (tender_id, work_key, unit_key) do update set work_name = excluded.work_name, unit = excluded.unit,
      comment = excluded.comment, url = excluded.url, s3_document_id = excluded.s3_document_id`)
  const count = (table, where = 'true') => ctx().sql(`select count(*) from public.${table} where ${where}`)
  const tender = (run, f) => ins(run, f)
  const editor = (text) => ctx().as(U.tender, text)

  describe('расчёт цены и суммы в базе', () => {
    it('сумма → точная цена: сумма × объём даёт введённую сумму, цена округлена до копеек; кто и версия записаны', () => {
      const a = tender(editor, { name: 'Монтаж  откосов', unit: 'м2', input: 'total', value: 100000, volume: 3 })
      S.a = a.id
      assert.deepEqual([a.input, a.value, a.volume, a.total, a.price, a.ver, a.by], ['total', '100000', '3', '100000.00', '33333.33', 1, U.tender])
      assert.match(a.exact, /^33333\.3333333333/)
      assert.equal(ctx().sql(`select (round(work_price_exact * volume_at_input, 2) = work_total)::text from public.tender_work_rates where id = '${a.id}'`), 'true')
      // Цена в копейках × объём сумму не даёт (99 999,99) — поэтому карточка считает по точной цене.
      assert.equal(ctx().sql(`select (work_price * volume_at_input = work_total)::text from public.tender_work_rates where id = '${a.id}'`), 'false')
      const b = tender(editor, { name: 'Окраска стен', unit: 'м2', input: 'total', value: 1000, volume: 7 })
      assert.deepEqual([b.total, b.price], ['1000.00', '142.86'])
      assert.equal(ctx().sql(`select (round(work_price_exact * 7, 2) = 1000.00)::text from public.tender_work_rates where id = '${b.id}'`), 'true')
    })

    it('цена → сумма: цена × объём; без объёма и при нулевом объёме суммы нет; точная цена — как введена', () => {
      const a = tender(editor, { name: 'Устройство перегородок', input: 'unit', value: 250.5, volume: 4 })
      assert.deepEqual([a.input, a.price, a.exact, a.total], ['unit', '250.50', '250.5', '1002.00'])
      const b = tender(editor, { name: 'Штукатурка', input: 'unit', value: 12.345, volume: 2 })
      assert.deepEqual([b.price, b.exact, b.total], ['12.35', '12.345', '24.69'])
      const c = tender(editor, { name: 'Грунтовка без объёма', input: 'unit', value: 80 })
      assert.deepEqual([c.price, c.total, c.volume], ['80.00', null, null])
      const d = tender(editor, { name: 'Грунтовка с нулевым объёмом', input: 'unit', value: 80, volume: 0 })
      assert.deepEqual([d.price, d.total], ['80.00', null])
    })

    it('import — как unit: цена = значение, сумма = цена × объём; 12,345 × 1000 = 12 345,00', () => {
      const a = tender(editor, { name: 'Демонтаж ограждения', input: 'import', value: 99.99, volume: 10 })
      assert.deepEqual([a.input, a.price, a.exact, a.total], ['import', '99.99', '99.99', '999.90'])
      const b = tender(editor, { name: 'Отделка по импорту', input: 'import', value: 12.345, volume: 1000 })
      assert.deepEqual([b.value, b.price, b.exact, b.total], ['12.345', '12.35', '12.345', '12345.00'])
      const c = tender(editor, { name: 'Import без объёма', input: 'import', value: 55 })
      assert.deepEqual([c.price, c.total], ['55.00', null])
    })

    it('цену задаёт только значение и способ ввода: запись одного work_price и цена, не равная вычисленной (в том числе при смене способа), — отказ; строка не меняется', () => {
      const fail = (text) => runVerbose(ctx().port(), text)
      const tryIns = (f) => fail(`insert into public.tender_work_rates (tender_id, estimate_name, work_name, unit, price_input, input_value, volume_at_input, work_price)
        values ('${T1}', 'Основная смета', ${lit(f.name)}, 'м2', ${lit(f.input)}, ${num(f.value)}, ${num(f.volume)}, ${num(f.price)})`)
      const refused = (e, hint, re, label) => {
        assert.deepEqual([e.ok, e.code, e.hint], [false, '23514', hint], label)
        assert.match(e.message, re, label)
      }
      // Вставка: одна цена, цена с import без значения, значение и чужая цена.
      refused(tryIns({ name: 'Только цена', price: 123.45 }), 'work_value', /способ ввода/, 'вставка одной цены')
      refused(tryIns({ name: 'Import только цена', input: 'import', price: 55, volume: 2 }), 'work_value', /больше нуля/, 'import без значения')
      refused(tryIns({ name: 'Значение и чужая цена', input: 'unit', value: 80, volume: 2, price: 79 }), 'work_value', /Цену задаёт значение ввода/, 'вставка с другой ценой')
      assert.equal(count('tender_work_rates', `work_name in ('Только цена', 'Import только цена', 'Значение и чужая цена')`), '0')
      const ok = tender(editor, { name: 'Значение и верная цена', input: 'unit', value: 80, volume: 2, price: 80 })
      assert.deepEqual([ok.price, ok.total], ['80.00', '160.00'])
      // Правка: одна цена; цена и объём вместе; смена способа вместе с ценой, не равной вычисленной.
      const t = tender(editor, { name: 'Переходы способа', input: 'total', value: 100000, volume: 3 })
      const u = tender(editor, { name: 'Переходы способа unit', input: 'unit', value: 80, volume: 2 })
      const i = tender(editor, { name: 'Переходы способа import', input: 'import', value: 90, volume: 2 })
      const set = (r, text) => fail(`update public.tender_work_rates set ${text} where id = '${r.id}'`)
      refused(set(t, 'work_price = 150'), 'work_value', /Цену задаёт значение ввода/, 'total: одна цена')
      refused(set(u, 'work_price = 90'), 'work_value', /Цену задаёт значение ввода/, 'unit: одна цена')
      refused(set(i, 'work_price = 95'), 'work_value', /Цену задаёт значение ввода/, 'import: одна цена')
      refused(set(u, 'work_price = 200, volume_at_input = 4'), 'work_value', /Цену задаёт значение ввода/, 'unit: цена и объём')
      refused(set(t, 'work_price = 200, volume_at_input = 4'), 'work_value', /Цену задаёт значение ввода/, 'total: цена и объём')
      for (const [row, to] of [[t, 'unit'], [t, 'import'], [u, 'total'], [u, 'import'], [i, 'unit'], [i, 'total']]) {
        refused(set(row, `price_input = '${to}', work_price = 7`), 'work_value', /Цену задаёт значение ввода/, `${row.input} → ${to} с чужой ценой`)
      }
      assert.deepEqual([rateBy(`id = '${t.id}'`), rateBy(`id = '${u.id}'`), rateBy(`id = '${i.id}'`)], [t, u, i], 'отказы ничего не изменили')
      // Клиент, посчитавший цену сам и верно, не мешает.
      assert.equal(upd(editor, u.id, 'input_value = 95, work_price = 95').price, '95.00')
    })

    it('смена способа с тем же числом — законный ввод: значение считается в новом смысле (unit 95 при объёме 5 → total 95: цена 19, сумма 95; и обратно)', () => {
      const x = tender(editor, { name: 'Смена способа с тем же числом', input: 'unit', value: 95, volume: 5 })
      assert.deepEqual([x.price, x.total], ['95.00', '475.00'])
      const toTotal = upd(editor, x.id, `price_input = 'total', input_value = 95`)
      assert.deepEqual([toTotal.input, toTotal.value, toTotal.price, toTotal.total, toTotal.ver], ['total', '95', '19.00', '95.00', 2])
      assert.equal(ctx().sql(`select (round(work_price_exact * volume_at_input, 2) = 95.00)::text from public.tender_work_rates where id = '${x.id}'`), 'true')
      const toUnit = upd(editor, x.id, `price_input = 'unit', input_value = 95`)
      assert.deepEqual([toUnit.input, toUnit.price, toUnit.exact, toUnit.total, toUnit.ver], ['unit', '95.00', '95', '475.00', 3])
      const toImport = upd(editor, x.id, `price_input = 'import', input_value = 95`)
      assert.deepEqual([toImport.input, toImport.price, toImport.total, toImport.ver], ['import', '95.00', '475.00', 4])
      const back = upd(editor, x.id, `price_input = 'total', input_value = 95, work_price = 19`)
      assert.deepEqual([back.input, back.price, back.total], ['total', '19.00', '95.00'])
      // Способ без значения в запросе — то же число в новом смысле (клиент при смене способа всегда передаёт введённое значение).
      const only = upd(editor, x.id, `price_input = 'unit'`)
      assert.deepEqual([only.input, only.value, only.price, only.total], ['unit', '95', '95.00', '475.00'])
      // Цену при этом считает база: своя цена, не равная вычисленной, — отказ (проверено выше).
    })

    it('смена способа со значением: total → unit / import и обратно — цена и сумма считаются от нового значения, старое значение в цену не попадает', () => {
      const t = tender(editor, { name: 'Смена способа со значением', input: 'total', value: 100000, volume: 3 })
      const toUnit = upd(editor, t.id, `price_input = 'unit', input_value = 150`)
      assert.deepEqual([toUnit.input, toUnit.price, toUnit.exact, toUnit.total, toUnit.ver], ['unit', '150.00', '150', '450.00', 2])
      const toImport = upd(editor, t.id, `price_input = 'import', input_value = 150.5`)
      assert.deepEqual([toImport.input, toImport.price, toImport.exact, toImport.total, toImport.volume], ['import', '150.50', '150.5', '451.50', '3'])
      const toTotal = upd(editor, t.id, `price_input = 'total', input_value = 600`)
      assert.deepEqual([toTotal.input, toTotal.price, toTotal.total], ['total', '200.00', '600.00'])
      // Значение, объём и цена вместе — цена обязана сойтись с вычисленной.
      const both = upd(editor, t.id, `input_value = 900, volume_at_input = 4, work_price = 225`)
      assert.deepEqual([both.price, both.total, both.volume], ['225.00', '900.00', '4'])
    })

    it('смена только объёма пересчитывает от текущего значения без потери копеек: сумма остаётся введённой, у unit и import сумма = цена × объём', () => {
      const t = tender(editor, { name: 'Только объём total', input: 'total', value: 1000, volume: 7 })
      const sum = (r) => ctx().sql(`select round(work_price_exact * volume_at_input, 2)::text from public.tender_work_rates where id = '${r.id}'`)
      assert.equal(t.price, '142.86')
      for (const [volume, price] of [[8, '125.00'], [3, '333.33'], [7, '142.86'], [13, '76.92']]) {
        const r = upd(editor, t.id, `volume_at_input = ${volume}`)
        assert.deepEqual([r.price, r.total, r.value], [price, '1000.00', '1000'], `объём ${volume}`)
        assert.equal(sum(r), '1000.00', `объём ${volume}: сумма × объём`)
      }
      const e = runVerbose(ctx().port(), `update public.tender_work_rates set volume_at_input = 0 where id = '${t.id}'`)
      assert.deepEqual([e.code, e.hint], ['23514', 'work_volume'])
      const u = tender(editor, { name: 'Только объём unit', input: 'unit', value: 210.5, volume: 4 })
      const more = upd(editor, u.id, 'volume_at_input = 5')
      assert.deepEqual([more.price, more.exact, more.total], ['210.50', '210.5', '1052.50'])
      const none = upd(editor, u.id, 'volume_at_input = null')
      assert.deepEqual([none.price, none.total, none.volume], ['210.50', null, null])
    })

    it('upsert страницы: устаревшая work_price не мешает и заменяется новой, цена по новому значению; вставка одной цены — отказ; смена способа с тем же числом проходит', () => {
      const r = tender(editor, { name: 'Upsert цены', input: 'unit', value: 80, volume: 2 })
      const upsert = (f, run = (text) => ctx().as(U.tender, text)) => run(`insert into public.tender_work_rates
          (tender_id, estimate_name, work_name, unit, price_input, input_value, volume_at_input${f.price === undefined ? '' : ', work_price'})
        values ('${T1}', 'Основная смета', 'Upsert цены', 'м2', ${lit(f.input)}, ${num(f.value)}, ${num(f.volume)}${f.price === undefined ? '' : `, ${f.price}`})
        on conflict (tender_id, estimate_name, work_key, unit_key) do update set price_input = excluded.price_input,
          input_value = excluded.input_value, volume_at_input = excluded.volume_at_input${f.price === undefined ? '' : ', work_price = excluded.work_price'}`)
      // Клиент прислал все поля, work_price — прежняя (80), значение новое (95).
      upsert({ input: 'unit', value: 95, volume: 2, price: 80 })
      let row = rateBy(`id = '${r.id}'`)
      assert.deepEqual([row.price, row.value, row.total, row.ver], ['95.00', '95', '190.00', 2])
      // Без work_price в списке полей — то же.
      upsert({ input: 'unit', value: 100, volume: 2 })
      assert.deepEqual([rateBy(`id = '${r.id}'`).price, rateBy(`id = '${r.id}'`).total], ['100.00', '200.00'])
      // Со способом total: сумма новая, цена от неё.
      upsert({ input: 'total', value: 600, volume: 3, price: 100 })
      row = rateBy(`id = '${r.id}'`)
      assert.deepEqual([row.input, row.price, row.total], ['total', '200.00', '600.00'])
      // Тот же способ и значение, прежняя цена — запись без изменений.
      const ver = rateBy(`id = '${r.id}'`).ver
      upsert({ input: 'total', value: 600, volume: 3, price: 200 })
      assert.equal(rateBy(`id = '${r.id}'`).ver, ver)
      // Одна цена (import без значения) — отказ.
      const fail = (f) => upsert(f, (text) => runVerbose(ctx().port(), text))
      const onlyPrice = fail({ input: 'import', value: null, volume: 3, price: 150 })
      assert.deepEqual([onlyPrice.ok, onlyPrice.code, onlyPrice.hint], [false, '23514', 'work_value'])
      assert.equal(rateBy(`id = '${r.id}'`).price, '200.00', 'отказ ничего не изменил')
      // Способ другой, число то же — обычный ввод: 600 как цена за единицу.
      upsert({ input: 'unit', value: 600, volume: 3 })
      assert.deepEqual([rateBy(`id = '${r.id}'`).input, rateBy(`id = '${r.id}'`).price, rateBy(`id = '${r.id}'`).total], ['unit', '600.00', '1800.00'])
    })

    it('вычисляемые поля напрямую не пишутся: work_total и work_price_exact — как были; без смены ввода запись ничего не меняет; настоящая правка считается базой', () => {
      const r = tender(editor, { name: 'Прямая запись вычисляемых', input: 'total', value: 1000, volume: 7 })
      const before = rateBy(`id = '${r.id}'`)
      for (const set of ['work_total = 1', 'work_price_exact = 5', 'work_total = 1, work_price_exact = 5', `updated_by = '${U.view}'`, 'price_input = price_input', `work_price = ${before.price}`]) {
        const after = upd((text) => ctx().as(U.admin, text), r.id, set)
        assert.deepEqual(after, before, set)
      }
      assert.equal(ctx().sql(`select (work_total = 1000.00 and round(work_price_exact * 7, 2) = 1000.00)::text from public.tender_work_rates where id = '${r.id}'`), 'true')
      // Вместе с настоящей правкой вычисляемые поля тоже считает база, а не клиент.
      const real = upd(editor, r.id, 'input_value = 2000, work_total = 1, work_price_exact = 5')
      assert.deepEqual([real.total, real.price, real.ver], ['2000.00', '285.71', before.ver + 1])
      assert.equal(ctx().sql(`select (round(work_price_exact * 7, 2) = 2000.00)::text from public.tender_work_rates where id = '${r.id}'`), 'true')
      const imp = upd(editor, r.id, `price_input = 'import', input_value = 100, work_total = 1, work_price_exact = 5`)
      assert.deepEqual([imp.price, imp.exact, imp.total], ['100.00', '100', '700.00'])
      assert.equal(count('tender_work_rate_log', `rate_id = '${r.id}'`), '3', 'вставка и две настоящие правки; прямая запись вычисляемых — без записи')
    })

    it('отказы: сумма при нулевом, пустом и отрицательном объёме, нулевое, отрицательное и пустое значение, меньше копейки, вставка одной цены — строка не пишется', () => {
      const before = count('tender_work_rates')
      const attempt = (f) => runVerbose(ctx().port(), `insert into public.tender_work_rates (tender_id, estimate_name, work_name, unit, price_input, input_value, volume_at_input, work_price)
        values ('${T1}', 'Основная смета', ${lit(f.name)}, 'м2', ${lit(f.input)}, ${num(f.value)}, ${num(f.volume)}, ${num(f.price)})`)
      for (const volume of [0, null, -5]) {
        const e = attempt({ name: `Сумма при объёме ${volume}`, input: 'total', value: 1000, volume })
        assert.deepEqual([e.ok, e.code, e.hint, e.message], [false, '23514', 'work_volume', 'Сумму можно ввести только у позиции с объёмом'], String(volume))
      }
      for (const [input, value] of [['total', 0], ['total', -1], ['total', null], ['unit', 0], ['unit', -3], ['unit', null], ['import', 0]]) {
        const e = attempt({ name: `Значение ${input} ${value}`, input, value, volume: 2 })
        assert.deepEqual([e.ok, e.code, e.hint], [false, '23514', 'work_value'], `${input} ${value}`)
        assert.match(e.message, /больше нуля/)
      }
      for (const f of [{ input: 'unit', value: 0.004, volume: 2 }, { input: 'total', value: 0.01, volume: 100 }]) {
        const e = attempt({ name: `Меньше копейки ${f.input}`, ...f })
        assert.deepEqual([e.code, e.hint, e.message], ['23514', 'work_value', 'Цена за единицу выходит меньше копейки'], f.input)
      }
      for (const price of [0, -1, null, 150]) {
        const e = attempt({ name: `Прямая цена ${price}`, price })
        assert.deepEqual([e.code, e.hint], ['23514', 'work_value'], String(price))
        assert.match(e.message, /Цену задаёт значение ввода/)
      }
      // Способ ввода — только unit | total | import: правка одного поля price_input другим значением не проходит.
      const bad = runVerbose(ctx().port(), `update public.tender_work_rates set price_input = 'x' where id = '${S.a}'`)
      assert.equal(bad.ok, false)
      assert.match(bad.message, /tender_work_rates_price_input_check/)
      assert.equal(runVerbose(ctx().port(), `insert into public.tender_work_rates (tender_id, estimate_name, work_name, price_input, input_value, work_price) values ('${T1}', '  ', 'Позиция', 'unit', 1, 1)`).ok, false, 'пустое имя ВОР')
      assert.equal(runVerbose(ctx().port(), `insert into public.tender_work_rates (tender_id, estimate_name, work_name, price_input, input_value, work_price) values ('${T1}', 'Основная смета', '   ', 'unit', 1, 1)`).ok, false, 'пустое наименование')
      assert.equal(count('tender_work_rates'), before, 'ни одна строка не записана')
    })

    it('row_version растёт при каждом изменении, updated_by — тот, кто правил; запись без изменений версию и «кто изменил» не трогает', () => {
      const r = tender(editor, { name: 'Версия строки', input: 'unit', value: 10, volume: 2 })
      assert.deepEqual([r.ver, r.by], [1, U.tender])
      const first = upd(editor, r.id, 'input_value = 11')
      const second = ctx().as(U.admin, `with u as (update public.tender_work_rates set input_value = 12 where id = '${r.id}' returning *) select ${RATE} from u`)
      assert.deepEqual([first.ver, first.price, first.total], [2, '11.00', '22.00'])
      const sec = JSON.parse(second)
      assert.deepEqual([sec.ver, sec.price, sec.total, sec.by], [3, '12.00', '24.00', U.admin])
      // Другое написание того же ключа и повтор тех же значений — не изменение: версия, автор и время остаются.
      const stamp = ctx().sql(`select updated_at::text from public.tender_work_rates where id = '${r.id}'`)
      const same = upd(editor, r.id, `unit = 'м²', work_name = upper(work_name), input_value = 12`)
      assert.deepEqual([same.ver, same.by, same.price, same.unit, same.name], [3, U.admin, '12.00', 'м2', 'Версия строки'])
      assert.equal(ctx().sql(`select updated_at::text from public.tender_work_rates where id = '${r.id}'`), stamp)
      assert.equal(ctx().sql(`select (updated_at > created_at)::text from public.tender_work_rates where id = '${r.id}'`), 'true')
    })

    it('оптимистичная блокировка: правка и upsert с прочитанной, но не текущей row_version — 40001; с текущей (в том числе пустая) проходит; без row_version не проверяется', () => {
      const fail = (text) => runVerbose(ctx().port(), text)
      const r = tender(editor, { name: 'Блокировка версии', input: 'unit', value: 10, volume: 2 })
      assert.equal(r.ver, 1)
      // Первая правка с версией 1 проходит, база поднимает версию; вторая с той же прочитанной версией — отказ.
      assert.equal(upd(editor, r.id, 'input_value = 11, row_version = 1').ver, 2)
      const stale = fail(`update public.tender_work_rates set input_value = 12, row_version = 1 where id = '${r.id}'`)
      assert.deepEqual([stale.ok, stale.code, stale.hint, stale.message], [false, '40001', 'row_version', 'Строку изменили — обновите данные'])
      assert.equal(rateBy(`id = '${r.id}'`).price, '11.00')
      // Пустая правка с текущей версией проходит и версию не растит; правка без версии (PATCH по id) не проверяется.
      assert.equal(upd(editor, r.id, 'input_value = 11, row_version = 2').ver, 2)
      assert.equal(upd(editor, r.id, 'input_value = 13').ver, 3)
      // Upsert с версией в теле: устаревшая — отказ, текущая — проходит; без версии в теле — создание, версия не проверяется.
      const upsert = (version, value, run = (text) => ctx().as(U.tender, text)) => run(`insert into public.tender_work_rates
          (tender_id, estimate_name, work_name, unit, price_input, input_value, volume_at_input, row_version)
        values ('${T1}', 'Основная смета', 'Блокировка версии', 'м2', 'unit', ${value}, 2, ${version})
        on conflict (tender_id, estimate_name, work_key, unit_key) do update set price_input = excluded.price_input,
          input_value = excluded.input_value, volume_at_input = excluded.volume_at_input, row_version = excluded.row_version`)
      for (const version of [1, 2, 4]) {
        const e = upsert(version, 20, (text) => fail(text))
        assert.deepEqual([e.ok, e.code, e.hint], [false, '40001', 'row_version'], `upsert с версией ${version}`)
      }
      assert.equal(rateBy(`id = '${r.id}'`).price, '13.00')
      upsert(3, 20)
      assert.deepEqual([rateBy(`id = '${r.id}'`).price, rateBy(`id = '${r.id}'`).ver], ['20.00', 4])
      upsert(4, 20)
      assert.equal(rateBy(`id = '${r.id}'`).ver, 4, 'пустой upsert с текущей версией версию не растит')
      // Версия у новой строки — переданная клиентом (по умолчанию 1); после первой записи растёт обычным порядком.
      const fresh = tender(editor, { name: 'Блокировка версии 2', input: 'unit', value: 5, volume: 1 })
      assert.equal(fresh.ver, 1)
      assert.equal(count('tender_work_rate_log', `rate_id = '${r.id}'`), '4', 'вставка и три настоящие правки; отказы и пустые правки — без записи')
    })
  })

  describe('upsert существующей позиции и одновременное создание', () => {
    it('upsert существующей позиции: цена, не равная ни вычисленной, ни сохранённой, — 23514; не текущая версия (больше 1) при такой цене — 40001; цена, равная сохранённой, не мешает', () => {
      const fail = (text) => runVerbose(ctx().port(), text)
      const r = tender(editor, { name: 'Upsert чужой цены', input: 'unit', value: 80, volume: 2 })
      upd(editor, r.id, 'input_value = 90')
      upd(editor, r.id, 'input_value = 100')
      assert.deepEqual([rateBy(`id = '${r.id}'`).price, rateBy(`id = '${r.id}'`).ver], ['100.00', 3])
      const upsert = ({ price, version }, run = (text) => ctx().as(U.tender, text)) => run(`insert into public.tender_work_rates
          (tender_id, estimate_name, work_name, unit, price_input, input_value, volume_at_input, work_price, row_version)
        values ('${T1}', 'Основная смета', 'Upsert чужой цены', 'м2', 'unit', 110, 2, ${price}, ${version})
        on conflict (tender_id, estimate_name, work_key, unit_key) do update set price_input = excluded.price_input, input_value = excluded.input_value,
          volume_at_input = excluded.volume_at_input, work_price = excluded.work_price, row_version = excluded.row_version`)
      // Цена 999 не равна ни вычисленной (110), ни сохранённой (100): как у PATCH — 23514.
      const wrong = upsert({ price: 999, version: 3 }, fail)
      assert.deepEqual([wrong.ok, wrong.code, wrong.hint], [false, '23514', 'work_value'])
      assert.match(wrong.message, /Цену задаёт значение ввода/)
      // Версия тела 2 (больше 1) не равна текущей 3 — 40001 раньше отказа по цене; версия 1 неотличима от DEFAULT и до обновления не проверяется.
      const stale = upsert({ price: 999, version: 2 }, fail)
      assert.deepEqual([stale.ok, stale.code, stale.hint, stale.message], [false, '40001', 'row_version', 'Строку изменили — обновите данные'])
      assert.equal(upsert({ price: 999, version: 1 }, fail).code, '23514')
      assert.deepEqual([rateBy(`id = '${r.id}'`).price, rateBy(`id = '${r.id}'`).ver], ['100.00', 3], 'отказы ничего не изменили')
      // Устаревшая, но равная сохранённой цена и текущая версия — новая цена по значению.
      upsert({ price: 100, version: 3 })
      assert.deepEqual([rateBy(`id = '${r.id}'`).price, rateBy(`id = '${r.id}'`).total, rateBy(`id = '${r.id}'`).ver], ['110.00', '220.00', 4])
      // Цена, равная вычисленной, но версия не текущая: проверка версии на обновлении.
      assert.equal(upsert({ price: 110, version: 3 }, fail).code, '40001')
    })

    it('одновременное создание: новая позиция — row_version null; если её уже создал другой, upsert с null — 40001 и цена не меняется; создание новой позиции с null проходит', () => {
      const fail = (text) => runVerbose(ctx().port(), text)
      const create = (name, value, run = editor) => run(`insert into public.tender_work_rates
          (tender_id, estimate_name, work_name, unit, price_input, input_value, volume_at_input, row_version)
        values ('${T1}', 'Основная смета', ${lit(name)}, 'м2', 'unit', ${value}, 2, null)
        on conflict (tender_id, estimate_name, work_key, unit_key) do update set price_input = excluded.price_input,
          input_value = excluded.input_value, volume_at_input = excluded.volume_at_input, row_version = excluded.row_version`)
      create('Гонка создания', 50)
      const first = rateBy(`work_name = 'Гонка создания'`)
      assert.deepEqual([first.price, first.ver, first.by], ['50.00', 1, U.tender])
      for (const name of ['Гонка создания', 'ГОНКА  создания']) {
        const second = create(name, 70, fail)
        assert.deepEqual([second.ok, second.code, second.hint, second.message], [false, '40001', 'row_version', 'Позицию уже создал другой сотрудник — обновите данные'], name)
      }
      assert.deepEqual(rateBy(`work_name = 'Гонка создания'`), first, 'цена и версия не изменились')
      create('Гонка создания 2', 10)
      assert.deepEqual([rateBy(`work_name = 'Гонка создания 2'`).price, rateBy(`work_name = 'Гонка создания 2'`).ver], ['10.00', 1])
      // Другая единица — другая позиция: тоже новая.
      ctx().as(U.tender, `insert into public.tender_work_rates (tender_id, estimate_name, work_name, unit, price_input, input_value, row_version)
        values ('${T1}', 'Основная смета', 'Гонка создания', 'шт', 'unit', 5, null)`)
      assert.equal(count('tender_work_rates', `work_name = 'Гонка создания' and tender_id = '${T1}'`), '2')
    })
  })

  describe('ключ позиции и журнал', () => {
    it('«Монтаж  откосов» = «монтаж откосов», «м2» = «м²»: одна цена на позицию ВОР; другая единица, ВОР или тендер — другая позиция', () => {
      const a = rateBy(`id = '${S.a}'`)
      assert.equal(a.wkey, ctx().sql(`select public.supply_norm_name('монтаж откосов')`))
      assert.equal(a.ukey, 'м2')
      for (const [name, unit] of [['монтаж откосов', 'м²'], ['МОНТАЖ   ОТКОСОВ', 'м2'], ['Монтаж откосов', 'кв.м']]) {
        assert.throws(() => tender(editor, { name, unit, input: 'unit', value: 1 }), /tender_work_rates_tender_id_estimate_name_work_key_unit_key/, `${name} / ${unit}`)
      }
      const other = [tender(editor, { name: 'монтаж откосов', unit: 'м', input: 'unit', value: 1 }),
        tender(editor, { name: 'монтаж откосов', unit: 'м2', est: 'Смета 2', input: 'unit', value: 1 }),
        tender(editor, { tender: T3, name: 'монтаж откосов', unit: 'м2', input: 'unit', value: 1 })]
      assert.equal(new Set(other.map((o) => o.id)).size, 3)
      assert.equal(other[0].ukey, 'м')
      // Upsert страницы по ключу позиции меняет ту же строку; наименование и единица остаются первым написанием.
      const id = ctx().sql(`with u as (insert into public.tender_work_rates (tender_id, estimate_name, work_name, unit, price_input, input_value, volume_at_input)
          values ('${T1}', 'Основная смета', 'МОНТАЖ  откосов', 'м²', 'unit', 500, 2)
          on conflict (tender_id, estimate_name, work_key, unit_key) do update set work_name = excluded.work_name, unit = excluded.unit,
            price_input = excluded.price_input, input_value = excluded.input_value, volume_at_input = excluded.volume_at_input returning id) select id from u`)
      assert.equal(id, S.a)
      const up = rateBy(`id = '${S.a}'`)
      assert.deepEqual([up.name, up.unit, up.price, up.total], ['Монтаж  откосов', 'м2', '500.00', '1000.00'])
      assert.equal(count('tender_work_rates', `tender_id = '${T1}' and work_key = '${a.wkey}' and unit_key = 'м2' and estimate_name = 'Основная смета'`), '1')
    })

    it('позиция правкой не меняется: тендер, ВОР, наименование и единица другого ключа — отказ; то же написание (другой регистр, «м²») — принимается, остаётся первое', () => {
      const r = tender(editor, { name: 'Неизменяемая позиция', unit: 'шт', input: 'unit', value: 30, volume: 2 })
      const refuse = (set) => runVerbose(ctx().port(), `update public.tender_work_rates set ${set} where id = '${r.id}'`)
      for (const set of [`tender_id = '${T3}'`, `estimate_name = 'Другая смета'`, `work_name = 'Совсем другая работа'`, `unit = 'м'`, `work_name = 'Другая', unit = 'компл'`]) {
        const e = refuse(set)
        assert.deepEqual([e.ok, e.code, e.hint], [false, '23514', 'work_key'], set)
        assert.match(e.message, /нельзя перенести|определяют позицию/, set)
      }
      assert.deepEqual(rateBy(`id = '${r.id}'`), r, 'отказ ничего не изменил')
      assert.equal(count('tender_work_rate_log', `rate_id = '${r.id}'`), '1')
      // Тот же ключ: регистр, пробелы, «шт» ↔ «штук» — первое написание остаётся, версия и журнал не двигаются.
      const same = upd(editor, r.id, `work_name = 'НЕИЗМЕНЯЕМАЯ  позиция', unit = 'штук'`)
      assert.deepEqual([same.name, same.unit, same.ver, same.price], ['Неизменяемая позиция', 'шт', 1, '30.00'])
      // То же написание вместе с настоящей правкой цены — цена меняется, написание первое.
      const real = upd(editor, r.id, `work_name = 'неизменяемая позиция', unit = 'штука', input_value = 31`)
      assert.deepEqual([real.name, real.unit, real.ver, real.price, real.total], ['Неизменяемая позиция', 'шт', 2, '31.00', '62.00'])
      assert.equal(count('tender_work_rate_log', `rate_id = '${r.id}'`), '2')
      // Идентификатор и день создания не переписываются.
      const idBefore = ctx().sql(`select id from public.tender_work_rates where id = '${r.id}'`)
      ctx().sql(`update public.tender_work_rates set id = gen_random_uuid(), created_at = '2001-01-01', input_value = 32 where id = '${r.id}'`)
      assert.equal(ctx().sql(`select id from public.tender_work_rates where id = '${idBefore}'`), idBefore)
      assert.notEqual(ctx().sql(`select created_at::text from public.tender_work_rates where id = '${idBefore}'`).slice(0, 4), '2001')
      assert.equal(rateBy(`id = '${r.id}'`).price, '32.00')
    })

    it('ключ сверяется по текущей нормализации и только при смене написания: правка цены и удаление файла заметки проходят и после замены функции нормализации', () => {
      const r = tender(editor, { name: 'Ключ после смены нормализации', unit: 'шт', input: 'unit', value: 10, volume: 2 })
      const FILE = '00000000-0000-4000-8000-00000000e5a1'
      ctx().sql(`insert into public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category)
        values ('${FILE}', 'tender', '${T1}', 'tenders/${T1}/${FILE}.pdf', 'Счёт.pdf', 'work_doc')`)
      noteUpsert(editor, T1, 'Ключ после смены нормализации', 'шт', { comment: 'С файлом', doc: FILE })
      const original = ctx().sql(`select pg_get_functiondef('public.supply_norm_name(text)'::regprocedure)`)
      try {
        // Нормализация другая: ключ существующей строки (по сохранённому work_key) больше не совпадает с ключом её наименования.
        ctx().sql(`create or replace function public.supply_norm_name(p_name text) returns text language sql immutable parallel safe
          set search_path = pg_catalog as $$ select 'v2:' || lower(coalesce(p_name, '')) $$`)
        assert.notEqual(ctx().sql(`select public.supply_norm_name('Ключ после смены нормализации')`), rateBy(`id = '${r.id}'`).wkey)
        const edited = upd(editor, r.id, 'input_value = 12')
        assert.deepEqual([edited.price, edited.total, edited.ver], ['12.00', '24.00', 2], 'правка цены проходит')
        ctx().sql(`delete from public.s3_documents where id = '${FILE}'`)
        const note = noteBy(`work_name = 'Ключ после смены нормализации'`)
        assert.deepEqual([note.doc, note.comment, note.ver], [null, 'С файлом', 2], 'удаление файла (ON DELETE SET NULL) проходит')
        // Смена написания судится по текущей нормализации: тот же ключ — можно, другая работа — отказ.
        assert.equal(upd(editor, r.id, `work_name = upper(work_name)`).name, 'Ключ после смены нормализации')
        const e = runVerbose(ctx().port(), `update public.tender_work_rates set work_name = 'Совсем другая работа' where id = '${r.id}'`)
        assert.deepEqual([e.ok, e.code, e.hint], [false, '23514', 'work_key'])
        const n = runVerbose(ctx().port(), `update public.tender_work_position_notes set work_name = 'Совсем другая работа' where id = '${note.id}'`)
        assert.deepEqual([n.ok, n.code, n.hint], [false, '23514', 'work_key'])
      } finally {
        ctx().sql(original)
      }
      assert.equal(ctx().sql(`select public.supply_norm_name('Монтаж  откосов')`), rateBy(`id = '${S.a}'`).wkey, 'нормализация возвращена')
      editor(`delete from public.tender_work_rates where id = '${r.id}'`)
      editor(`delete from public.tender_work_position_notes where work_name = 'Ключ после смены нормализации'`)
    })

    it('upsert с другим написанием: первое остаётся; с той же ценой — журнал и версия не двигаются, с новой — запись «было / стало»', () => {
      const r = tender(editor, { name: 'Первое написание', unit: 'м2', input: 'unit', value: 40, volume: 3 })
      const upsert = (name, unit, value) => ctx().as(U.tender, `insert into public.tender_work_rates (tender_id, estimate_name, work_name, unit, price_input, input_value, volume_at_input)
          values ('${T1}', 'Основная смета', ${lit(name)}, ${lit(unit)}, 'unit', ${value}, 3)
          on conflict (tender_id, estimate_name, work_key, unit_key) do update set work_name = excluded.work_name, unit = excluded.unit,
            price_input = excluded.price_input, input_value = excluded.input_value, volume_at_input = excluded.volume_at_input`)
      upsert('ПЕРВОЕ  написание', 'м²', 40)
      let row = rateBy(`id = '${r.id}'`)
      assert.deepEqual([row.name, row.unit, row.ver, row.price], ['Первое написание', 'м2', 1, '40.00'])
      assert.equal(count('tender_work_rate_log', `rate_id = '${r.id}'`), '1', 'та же цена — без записи в журнале')
      upsert('первое написание', 'кв.м', 45)
      row = rateBy(`id = '${r.id}'`)
      assert.deepEqual([row.name, row.unit, row.ver, row.price, row.total], ['Первое написание', 'м2', 2, '45.00', '135.00'])
      const log = logOf(r.id)
      assert.deepEqual(log.map((l) => [l.op, l.oldPrice, l.newPrice, l.name]), [['insert', null, '40.00', 'Первое написание'], ['update', '40.00', '45.00', 'Первое написание']])
    })

    it('журнал: вставка, правка и удаление — кто, было и стало; правка без изменения цены и ввода записи не даёт; журнал переживает удаление строки', () => {
      const r = tender(editor, { name: 'Журналируемая работа', est: 'ВОР журнала', unit: 'шт', input: 'unit', value: 100, volume: 5 })
      upd(editor, r.id, 'input_value = 150')
      ctx().as(U.admin, `update public.tender_work_rates set price_input = 'total', input_value = 1000, volume_at_input = 5 where id = '${r.id}'`)
      const noop = count('tender_work_rate_log', `rate_id = '${r.id}'`)
      upd(editor, r.id, 'work_name = work_name')
      assert.equal(count('tender_work_rate_log', `rate_id = '${r.id}'`), noop, 'правка без изменения цены — без записи')
      editor(`delete from public.tender_work_rates where id = '${r.id}'`)
      assert.equal(count('tender_work_rates', `id = '${r.id}'`), '0')
      const log = logOf(r.id)
      assert.deepEqual(log.map((l) => l.op), ['insert', 'update', 'update', 'delete'])
      assert.deepEqual([log[0].oldPrice, log[0].newPrice, log[0].newInput, log[0].by, log[0].byName], [null, '100.00', 'unit', U.tender, 'Тендеров Т. Т.'])
      assert.deepEqual([log[1].oldPrice, log[1].newPrice, log[1].oldInput, log[1].newInput, log[1].by], ['100.00', '150.00', 'unit', 'unit', U.tender])
      assert.deepEqual([log[2].oldPrice, log[2].newPrice, log[2].oldInput, log[2].newInput, log[2].oldTotal, log[2].newTotal, log[2].by, log[2].byName],
        ['150.00', '200.00', 'unit', 'total', '750.00', '1000.00', U.admin, 'Админов А. А.'])
      assert.match(log[2].newExact, /^200(\.0+)?$/)
      assert.deepEqual([log[3].op, log[3].est, log[3].oldPrice, log[3].newPrice, log[3].by, log[3].name], ['delete', 'ВОР журнала', '200.00', null, U.tender, 'Журналируемая работа'])
    })

    it('прямой записи в журнал нет ни у кого: вставка, правка и удаление отклоняются (в том числе администратору)', () => {
      const before = count('tender_work_rate_log')
      const row = ctx().sql(`select id from public.tender_work_rate_log order by id limit 1`)
      for (const uid of [U.tender, U.admin, U.view]) {
        assert.throws(() => ctx().as(uid, `insert into public.tender_work_rate_log (tender_id, rate_id, op, estimate_name, work_name) values ('${T1}', gen_random_uuid(), 'insert', 'x', 'y')`),
          /permission denied|row-level security/, uid)
        for (const stmt of [`update public.tender_work_rate_log set new_price = 1 where id = ${row}`, `delete from public.tender_work_rate_log where id = ${row}`]) {
          let out
          try { out = ctx().as(uid, `with x as (${stmt} returning 1) select count(*) from x`) } catch (e) { out = /permission denied/.test(e.message) ? '0' : e.message }
          assert.equal(out, '0', `${uid}: ${stmt}`)
        }
      }
      assert.equal(count('tender_work_rate_log'), before)
    })
  })

  describe('права', () => {
    // Строки, которые читают и пробуют менять все: цена, комментарий, запись журнала.
    const prepare = () => {
      S.rights = tender(editor, { name: 'Строка для проверки прав', est: 'ВОР прав', input: 'unit', value: 1000, volume: 2 }).id
      noteUpsert(editor, T1, 'Строка для проверки прав', 'м2', { comment: 'Комментарий для проверки прав' })
      S.rightsNote = noteBy(`work_name = 'Строка для проверки прав'`).id
    }
    const read = (uid, table) => ctx().as(uid, `select count(*) from public.${table} where tender_id = '${T1}'`)
    const affected = (uid, stmt) => ctx().as(uid, `with x as (${stmt} returning 1) select count(*) from x`)

    it('правка «Тендеров» и администратор пишут цены и комментарии; читают три таблицы', () => {
      prepare()
      const wanted = () => ({ rates: count('tender_work_rates', `tender_id = '${T1}'`), notes: count('tender_work_position_notes', `tender_id = '${T1}'`), log: count('tender_work_rate_log', `tender_id = '${T1}'`) })
      const first = wanted()
      assert.ok(Number(first.rates) > 5 && Number(first.log) > 5 && Number(first.notes) >= 1)
      for (const uid of [U.tender, U.admin]) {
        const want = wanted()
        assert.equal(read(uid, 'tender_work_rates'), want.rates, uid)
        assert.equal(read(uid, 'tender_work_position_notes'), want.notes, uid)
        assert.equal(read(uid, 'tender_work_rate_log'), want.log, uid)
        const mine = tender((text) => ctx().as(uid, text), { name: `Право ${uid}`, input: 'unit', value: 5, volume: 1 })
        assert.equal(affected(uid, `update public.tender_work_rates set input_value = 6 where id = '${mine.id}'`), '1')
        noteUpsert((text) => ctx().as(uid, text), T1, `Право ${uid}`, 'м2', { comment: 'пишет' })
        assert.equal(affected(uid, `update public.tender_work_position_notes set comment = 'правит' where work_name = 'Право ${uid}'`), '1')
        assert.equal(affected(uid, `delete from public.tender_work_position_notes where work_name = 'Право ${uid}'`), '1')
        assert.equal(affected(uid, `delete from public.tender_work_rates where id = '${mine.id}'`), '1')
      }
    })

    it('просмотр «Тендеров» только читает: вставка — отказ правил, правка и удаление не задевают ни одной строки', () => {
      const want = count('tender_work_rates', `tender_id = '${T1}'`)
      assert.equal(read(U.view, 'tender_work_rates'), want)
      assert.equal(read(U.view, 'tender_work_rate_log'), count('tender_work_rate_log', `tender_id = '${T1}'`))
      assert.equal(read(U.view, 'tender_work_position_notes'), count('tender_work_position_notes', `tender_id = '${T1}'`))
      denied(U.view)
    })

    function denied(uid) {
      const rates = count('tender_work_rates')
      const notes = count('tender_work_position_notes')
      assert.throws(() => tender((text) => ctx().as(uid, text), { name: `Чужая цена ${uid}`, input: 'unit', value: 5, volume: 1 }), /row-level security/, 'вставка цены')
      assert.throws(() => noteUpsert((text) => ctx().as(uid, text), T1, `Чужой комментарий ${uid}`, 'м2', { comment: 'x' }), /row-level security/, 'вставка комментария')
      assert.equal(affected(uid, `update public.tender_work_rates set input_value = 1 where id = '${S.rights}'`), '0', 'правка цены')
      assert.equal(affected(uid, `delete from public.tender_work_rates where id = '${S.rights}'`), '0', 'удаление цены')
      assert.equal(affected(uid, `update public.tender_work_position_notes set comment = 'чужой' where id = '${S.rightsNote}'`), '0', 'правка комментария')
      assert.equal(affected(uid, `delete from public.tender_work_position_notes where id = '${S.rightsNote}'`), '0', 'удаление комментария')
      assert.equal(count('tender_work_rates'), rates)
      assert.equal(count('tender_work_position_notes'), notes)
      assert.equal(rateBy(`id = '${S.rights}'`).price, '1000.00')
      assert.equal(noteBy(`id = '${S.rightsNote}'`).comment, 'Комментарий для проверки прав')
    }

    it('правка только «Тендеров на материалы»: чтения и записи нет; журнал не читается', () => {
      for (const t of TABLES) assert.equal(read(U.materials, t), '0', t)
      denied(U.materials)
    })

    it('роль без разделов, подрядчик (даже с правами роли), заблокированный и чужая учётка — ни чтения, ни записи', () => {
      for (const uid of [U.none, U.contractor, U.blocked, U.stranger]) {
        for (const t of TABLES) assert.equal(read(uid, t), '0', `${uid}: ${t}`)
        denied(uid)
      }
      // Токен без права «authenticated» не пускает и того, кто имеет право.
      if (ctx().kind === 'yandex') {
        assert.equal(ctx().as(U.tender, `select count(*) from public.tender_work_rates`, 'anon'), '0', 'роль из токена — anon')
        assert.throws(() => ctx().as(U.tender, `insert into public.tender_work_position_notes (tender_id, work_name, comment) values ('${T1}', 'Гость', 'x')`, 'anon'), /row-level security/)
      } else {
        for (const t of TABLES) assert.throws(() => ctx().as(U.tender, `select count(*) from public.${t}`, 'anon'), /permission denied/, `гость: ${t}`)
      }
    })

    it('служебная операция пишет мимо правил, а журнал за неё пишет триггер', () => {
      const r = ins(ctx().internal, { name: 'Служебная вставка', input: 'unit', value: 10, volume: 3 })
      assert.deepEqual([r.price, r.total, r.by], ['10.00', '30.00', null])
      const log = logOf(r.id)
      assert.deepEqual([log.length, log[0].op, log[0].newPrice, log[0].by], [1, 'insert', '10.00', null])
    })
  })

  describe('комментарий и документ позиции', () => {
    const fileRow = (id, tenderId = T1) => ctx().sql(`insert into public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category)
      values ('${id}', 'tender', '${tenderId}', 'tenders/${tenderId}/${id}.pdf', 'Счёт.pdf', 'work_doc') returning id`).split('\n')[0]
    const put = (name, unit, fields) => noteUpsert(editor, T1, name, unit, fields)
    const FILE_1 = '00000000-0000-4000-8000-00000000e501'
    const FILE_2 = '00000000-0000-4000-8000-00000000e502'

    it('одна строка на позицию тендера: ключи считает база, комментарий без пробелов по краям, версия и «кто изменил»; другое написание — та же строка', () => {
      put('Монтаж  откосов', 'м2', { comment: '  Цена по КП Альфа, без материалов  ' })
      const n = noteBy(`tender_id = '${T1}' and work_name = 'Монтаж  откосов'`)
      assert.deepEqual([n.comment, n.ver, n.by, n.url, n.doc, n.wkey, n.ukey], ['Цена по КП Альфа, без материалов', 1, U.tender, null, null, rateBy(`id = '${S.a}'`).wkey, 'м2'])
      ctx().as(U.admin, `insert into public.tender_work_position_notes (tender_id, work_name, unit, comment) values ('${T1}', 'монтаж откосов', 'м²', 'Пересмотрено')
        on conflict (tender_id, work_key, unit_key) do update set comment = excluded.comment`)
      assert.equal(count('tender_work_position_notes', `tender_id = '${T1}' and work_key = '${n.wkey}'`), '1')
      const again = noteBy(`id = '${n.id}'`)
      assert.deepEqual([again.comment, again.ver, again.by, again.name, again.unit], ['Пересмотрено', 2, U.admin, 'Монтаж  откосов', 'м2'], 'написание — первое')
      // Повтор тех же значений другим написанием — не изменение: версия и автор остаются.
      const stamp = ctx().sql(`select updated_at::text from public.tender_work_position_notes where id = '${n.id}'`)
      put('МОНТАЖ откосов', 'м²', { comment: 'Пересмотрено' })
      const same = noteBy(`id = '${n.id}'`)
      assert.deepEqual([same.ver, same.by, same.name, same.unit], [2, U.admin, 'Монтаж  откосов', 'м2'])
      assert.equal(ctx().sql(`select updated_at::text from public.tender_work_position_notes where id = '${n.id}'`), stamp)
      // Позиция правкой не меняется: другой тендер, другая работа или единица — отказ.
      for (const set of [`tender_id = '${T3}'`, `work_name = 'Другая работа'`, `unit = 'м'`]) {
        const e = runVerbose(ctx().port(), `update public.tender_work_position_notes set ${set} where id = '${n.id}'`)
        assert.deepEqual([e.ok, e.code, e.hint], [false, '23514', 'work_key'], set)
      }
      assert.deepEqual(noteBy(`id = '${n.id}'`), same)
      // Другая единица или другой тендер — другая позиция.
      put('Монтаж  откосов', 'м', { comment: 'Погонные метры' })
      noteUpsert(editor, T3, 'Монтаж  откосов', 'м2', { comment: 'Другой тендер' })
      assert.equal(count('tender_work_position_notes', `work_key = '${n.wkey}'`), '3')
    })

    it('оптимистичная блокировка заметки: правка и upsert с не текущей row_version — 40001; с текущей проходит; пустая правка версию не растит', () => {
      const fail = (text) => runVerbose(ctx().port(), text)
      put('Блокировка заметки', 'шт', { comment: 'Первая' })
      const n = noteBy(`work_name = 'Блокировка заметки'`)
      assert.equal(n.ver, 1)
      const patch = (version, comment) => `update public.tender_work_position_notes set comment = '${comment}', row_version = ${version} where id = '${n.id}'`
      editor(patch(1, 'Вторая'))
      assert.equal(noteBy(`id = '${n.id}'`).ver, 2)
      const stale = fail(patch(1, 'Третья'))
      assert.deepEqual([stale.ok, stale.code, stale.hint, stale.message], [false, '40001', 'row_version', 'Строку изменили — обновите данные'])
      assert.equal(noteBy(`id = '${n.id}'`).comment, 'Вторая')
      editor(patch(2, 'Вторая'))
      assert.equal(noteBy(`id = '${n.id}'`).ver, 2, 'пустая правка с текущей версией версию не растит')
      const upsert = (version, comment, run = editor) => run(`insert into public.tender_work_position_notes (tender_id, work_name, unit, comment, row_version)
          values ('${T1}', 'Блокировка заметки', 'шт', '${comment}', ${version})
        on conflict (tender_id, work_key, unit_key) do update set comment = excluded.comment, row_version = excluded.row_version`)
      for (const version of [1, 3]) {
        const e = upsert(version, 'Четвёртая', fail)
        assert.deepEqual([e.ok, e.code, e.hint], [false, '40001', 'row_version'], `upsert с версией ${version}`)
      }
      assert.equal(noteBy(`id = '${n.id}'`).comment, 'Вторая')
      upsert(2, 'Четвёртая')
      assert.deepEqual([noteBy(`id = '${n.id}'`).comment, noteBy(`id = '${n.id}'`).ver], ['Четвёртая', 3])
      // Без row_version в теле (PATCH по id или upsert без версии) блокировка не действует.
      put('Блокировка заметки', 'шт', { comment: 'Пятая' })
      assert.deepEqual([noteBy(`id = '${n.id}'`).comment, noteBy(`id = '${n.id}'`).ver], ['Пятая', 4])
    })

    it('одновременное создание заметки: upsert новой позиции (row_version null), когда её уже создал другой, — 40001 и комментарий не меняется; новая позиция проходит', () => {
      const fail = (text) => runVerbose(ctx().port(), text)
      const create = (name, comment, run = editor) => run(`insert into public.tender_work_position_notes (tender_id, work_name, unit, comment, row_version)
          values ('${T1}', ${lit(name)}, 'шт', ${lit(comment)}, null)
        on conflict (tender_id, work_key, unit_key) do update set comment = excluded.comment, row_version = excluded.row_version`)
      create('Гонка заметки', 'Первая')
      const first = noteBy(`work_name = 'Гонка заметки'`)
      assert.deepEqual([first.comment, first.ver], ['Первая', 1])
      for (const name of ['Гонка заметки', 'ГОНКА  заметки']) {
        const e = create(name, 'Вторая', fail)
        assert.deepEqual([e.ok, e.code, e.hint, e.message], [false, '40001', 'row_version', 'Позицию уже создал другой сотрудник — обновите данные'], name)
      }
      assert.deepEqual(noteBy(`work_name = 'Гонка заметки'`), first)
      create('Гонка заметки 2', 'Новая')
      assert.deepEqual([noteBy(`work_name = 'Гонка заметки 2'`).comment, noteBy(`work_name = 'Гонка заметки 2'`).ver], ['Новая', 1])
    })

    it('комментарий до 2000 знаков; длиннее — отказ; пустой и из пробелов хранится как пусто', () => {
      put('Позиция с длинным комментарием', 'шт', { comment: 'я'.repeat(2000) })
      assert.equal(noteBy(`work_name = 'Позиция с длинным комментарием'`).comment.length, 2000)
      assert.throws(() => put('Позиция с длинным комментарием', 'шт', { comment: 'я'.repeat(2001) }), /tender_work_position_notes_comment_check/)
      assert.equal(noteBy(`work_name = 'Позиция с длинным комментарием'`).comment.length, 2000, 'прежний комментарий цел')
      put('Позиция с пустым комментарием', 'шт', { comment: '   ', url: 'https://example.invalid/кп' })
      assert.deepEqual([noteBy(`work_name = 'Позиция с пустым комментарием'`).comment], [null])
    })

    it('адрес документа: http(s) или сетевой путь \\\\сервер\\папка; прочее, с пробелом и длиннее 2000 — отказ', () => {
      for (const [i, url] of ['https://example.invalid/файл?x=1', 'http://example.invalid/a', 'HTTPS://EXAMPLE.INVALID/A', UNC].entries()) {
        put(`Позиция с адресом ${i}`, 'шт', { url })
        assert.equal(noteBy(`work_name = 'Позиция с адресом ${i}'`).url, url, url)
      }
      for (const url of ['ftp://example.invalid/a', 'example.invalid', 'javascript:alert(1)', 'https:// пробел', 'file:///etc/passwd', '\\серв', `https://${'a'.repeat(2000)}`]) {
        assert.throws(() => put('Позиция с плохим адресом', 'шт', { url }), /tender_work_position_notes_url_check/, url.slice(0, 40))
      }
      assert.equal(count('tender_work_position_notes', `work_name = 'Позиция с плохим адресом'`), '0')
      put('Позиция с адресом без пробелов', 'шт', { url: '  https://example.invalid/трим  ' })
      assert.equal(noteBy(`work_name = 'Позиция с адресом без пробелов'`).url, 'https://example.invalid/трим')
    })

    it('файл позиции: нет такого файла — отказ; файл удалили — строка и комментарий остаются, поле пусто (ON DELETE SET NULL)', () => {
      assert.throws(() => put('Позиция с файлом', 'шт', { comment: 'Счёт приложен', doc: '00000000-0000-4000-8000-00000000e5ff' }), /foreign key|внешн/)
      fileRow(FILE_1)
      fileRow(FILE_2)
      put('Позиция с файлом', 'шт', { comment: 'Счёт приложен', doc: FILE_1 })
      put('Позиция с файлом и ссылкой', 'шт', { url: 'https://example.invalid/кп', doc: FILE_2 })
      assert.equal(noteBy(`work_name = 'Позиция с файлом'`).doc, FILE_1)
      assert.deepEqual([noteBy(`work_name = 'Позиция с файлом и ссылкой'`).doc, noteBy(`work_name = 'Позиция с файлом и ссылкой'`).url], [FILE_2, 'https://example.invalid/кп'], 'ссылка и файл не исключают друг друга')
      ctx().sql(`delete from public.s3_documents where id in ('${FILE_1}', '${FILE_2}')`)
      const kept = noteBy(`work_name = 'Позиция с файлом'`)
      // Обнуление файла — обычная запись строки: версия растёт (клиент с прежней версией увидит изменение), «кто» — без вошедшего.
      assert.deepEqual([kept.doc, kept.comment, kept.ver, kept.by], [null, 'Счёт приложен', 2, null], 'комментарий остался; файл — пусто')
      assert.equal(noteBy(`work_name = 'Позиция с файлом и ссылкой'`).url, 'https://example.invalid/кп')
      assert.equal(count('tender_work_position_notes', `work_name like 'Позиция с файлом%'`), '2', 'строки на месте — пустую строку убирает клиент')
    })

    it('строку комментария и документа удаляет правка «Тендеров» (так клиент убирает пустую строку)', () => {
      assert.equal(editor(`with x as (delete from public.tender_work_position_notes where work_name = 'Позиция с файлом и ссылкой' returning 1) select count(*) from x`), '1')
    })
  })

  describe('каскад и журнал после удаления тендера', () => {
    it('тендер удалили — цены и комментарии ушли, журнал остался (с записями об удалении цен)', () => {
      const r = tender(editor, { tender: T2, name: 'Работа удаляемого тендера', input: 'unit', value: 40, volume: 2 })
      noteUpsert(editor, T2, 'Работа удаляемого тендера', 'м2', { comment: 'Уйдёт вместе с тендером' })
      const logBefore = Number(count('tender_work_rate_log', `tender_id = '${T2}'`))
      assert.ok(logBefore >= 1)
      ctx().sql(`delete from public.tenders where id = '${T2}'`)
      assert.equal(count('tender_work_rates', `tender_id = '${T2}'`), '0')
      assert.equal(count('tender_work_position_notes', `tender_id = '${T2}'`), '0')
      const log = logOf(r.id)
      assert.deepEqual(log.map((l) => l.op), ['insert', 'delete'], 'журнал пережил тендер: вставка и удаление цены')
      assert.equal(Number(count('tender_work_rate_log', `tender_id = '${T2}'`)), logBefore + 1)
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

// Миграция без одного из ключей нормализации не применяется и ничего не оставляет; ключи вернули — применяется.
function prerequisite(db, migration) {
  for (const fn of ['supply_norm_name', 'kp_norm_unit']) {
    psqlAt(db.port, `alter function public.${fn}(text) rename to ${fn}_away`)
    try {
      const r = runVerbose(db.port, `\\i ${migration}`)
      assert.equal(r.ok, false, `${fn}: миграция не должна применяться`)
      assert.equal(r.code, '42883')
      assert.match(r.message, /требуют ключей нормализации/)
      assert.equal(psqlAt(db.port, `select count(*) from pg_class where relname in (${TABLES.map(lit).join(', ')})`), '0', `${fn}: таблиц нет`)
      assert.equal(psqlAt(db.port, `select count(*) from pg_proc where proname like 'tender\\_work\\_%'`), '0', `${fn}: функций нет`)
    } finally {
      psqlAt(db.port, `alter function public.${fn}_away(text) rename to ${fn}`)
    }
  }
}

describe('Цены работ: база (Supabase)', { skip, timeout: 1800000 }, () => {
  let db
  let checkBefore = ''
  const sql = (text) => psqlAt(db.port, text)
  const as = (uid, text, role = 'authenticated') => psqlAt(db.port, `begin;
    set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role })}';
    set local role ${role};
    ${text};
    commit;`)
  const lines = (out) => out.split('\n').filter((l) => /^(OK|FAIL) /.test(l))
  const ctx = () => ({ kind: 'supabase', sql, as, internal: sql, port: () => db.port })

  before(() => {
    db = prepareSnapshot()
    checkBefore = psqlAt(db.port, null, { file: CHECK })
    prerequisite(db, MIGRATION)
    psqlAt(db.port, null, { file: MIGRATION })
    psqlAt(db.port, null, { file: MIGRATION })
    sql(SEED)
  })
  after(() => db?.stop())

  it('проверка для прода до миграции — FAIL, а не ошибка; после — все OK; повтор миграции безопасен и данных не трогает', () => {
    assert.equal(lines(checkBefore).length, 10, checkBefore)
    assert.equal(checkBefore.split('\n').filter(Boolean).length, 10, 'только строки OK / FAIL')
    assert.match(checkBefore, /^FAIL /m)
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(lines(out).filter((l) => l.startsWith('OK ')).length, 10, out)
    // Таблицы и политики на месте после двойного применения; новое применение данных не меняет (проверено ниже, после записи).
    assert.equal(sql(`select count(*) from pg_policies where schemaname = 'public' and tablename in (${TABLES.map(lit).join(', ')})`), '9')
  })

  it('Supabase: гость и «вошедший» получают только то, что выдано; журнал — только чтение', () => {
    for (const t of TABLES) assert.equal(sql(`select has_table_privilege('anon', 'public.${t}', 'select')::text`), 'false', t)
    assert.equal(sql(`select has_table_privilege('authenticated', 'public.tender_work_rate_log', 'insert,update,delete')::text`), 'false')
    assert.equal(sql(`select has_table_privilege('authenticated', 'public.tender_work_rate_log', 'select')::text`), 'true')
    assert.equal(sql(`select has_function_privilege('anon', 'public.tender_work_can_edit()', 'execute')::text`), 'false')
    assert.equal(sql(`select string_agg(roles::text, ',') from pg_policies where tablename = 'tender_work_rates'`), '{authenticated},{authenticated},{authenticated},{authenticated}')
  })

  scenarios(ctx)

  it('откат: политик, триггеров и функций нет, данные на месте, вошедшему закрыто; повтор отката безопасен', () => {
    const counts = TABLES.map((t) => sql(`select count(*) from public.${t}`))
    assert.ok(counts.every((c) => Number(c) > 0), counts.join())
    psqlAt(db.port, null, { file: ROLLBACK })
    psqlAt(db.port, null, { file: ROLLBACK })
    assert.deepEqual(TABLES.map((t) => sql(`select count(*) from public.${t}`)), counts, 'данные на месте')
    assert.equal(sql(`select count(*) from pg_policies where tablename in (${TABLES.map(lit).join(', ')})`), '0')
    assert.equal(sql(`select count(*) from pg_trigger where tgname like 'tender\\_work\\_%' and not tgisinternal`), '0')
    assert.equal(sql(`select count(*) from pg_proc where proname like 'tender\\_work\\_%'`), '0')
    for (const t of TABLES) assert.throws(() => as(U.tender, `select count(*) from public.${t}`), /permission denied/, t)
    assert.equal(sql(`select relrowsecurity::text from pg_class where oid = 'public.tender_work_rates'::regclass`), 'true')
    assert.match(psqlAt(db.port, null, { file: CHECK }), /^FAIL /m)
  })

  it('после отката миграция ложится снова: старые данные видны, расчёт и журнал работают, проверка — все OK', () => {
    const rates = sql('select count(*) from public.tender_work_rates')
    const log = Number(sql('select count(*) from public.tender_work_rate_log'))
    psqlAt(db.port, null, { file: MIGRATION })
    const out = psqlAt(db.port, null, { file: CHECK })
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(as(U.tender, `select count(*) from public.tender_work_rates`), rates)
    const r = JSON.parse(as(U.tender, `with i as (insert into public.tender_work_rates (tender_id, estimate_name, work_name, unit, price_input, input_value, volume_at_input)
      values ('${T1}', 'Основная смета', 'После отката', 'м2', 'total', 100, 3) returning *) select ${RATE} from i`))
    assert.deepEqual([r.price, r.total, r.ver, r.by], ['33.33', '100.00', 1, U.tender])
    assert.equal(Number(sql('select count(*) from public.tender_work_rate_log')), log + 1)
    assert.throws(() => as(U.view, `insert into public.tender_work_rates (tender_id, estimate_name, work_name, price_input, input_value) values ('${T1}', 'x', 'y', 'import', 1)`), /row-level security/)
  })
})

// Ограничение этого блока: Яндекс-вариант миграции применяется под суперпользователем слепка (psql postgres) с заготовкой osp_private и
// osp_meta, запросы вошедшего идут под учёткой без прав суперпользователя (work_probe), но владелец таблиц — суперпользователь, а не
// учётка портала. Поэтому живую проверку FORCE RLS на владельца, настоящих osp_private.bypass / role_in и отметки osp:internal у
// SECURITY DEFINER под одной учёткой, а также migrate.sh с проверкой прав (rights-check-body.sql) выполняет только
// tests/db/yandex-migrations.test.mjs — он пропускается без проверенной копии прода (migration/dumps).
describe('Цены работ: база Яндекса (одна учётка, правила FORCE RLS)', { skip, timeout: 1800000 }, () => {
  let db
  let checkBefore = ''
  const sql = (text) => psqlAt(db.port, text)
  const internal = (text) => psqlAt(db.port, `begin; set local application_name = 'osp:internal'; ${text}; commit;`)
  // Запрос вошедшего, как его передаёт шлюз: роль и пользователь — в токене; учётка без прав суперпользователя — правила по строкам действуют.
  const as = (uid, text, role = 'authenticated') => psqlAt(db.port, `begin;
    set local application_name = 'osp-api';
    set local "request.jwt.claims" = '${JSON.stringify({ sub: uid, role })}';
    set local role work_probe;
    ${text};
    commit;`)
  const lines = (out) => out.split('\n').filter((l) => /^(OK|FAIL) /.test(l))
  const ctx = () => ({ kind: 'yandex', sql, as, internal, port: () => db.port })

  before(() => {
    db = prepareSnapshot()
    // Заготовка базы Яндекса: закрытая схема (пропуск и роль из токена), записи о ролях политик.
    psqlAt(db.port, `
      CREATE SCHEMA IF NOT EXISTS osp_private;
      CREATE SCHEMA IF NOT EXISTS osp_meta;
      CREATE TABLE IF NOT EXISTS osp_meta.policy_roles (schema_name text NOT NULL, table_name text NOT NULL, policy_name text NOT NULL, roles text[] NOT NULL,
        PRIMARY KEY (schema_name, table_name, policy_name));
      CREATE OR REPLACE FUNCTION osp_private.bypass() RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(pg_catalog.current_setting('application_name', true), '') = 'osp:internal' OR coalesce(auth.role(), '') = 'service_role' $$;
      CREATE OR REPLACE FUNCTION osp_private.role_in(VARIADIC p_roles text[]) RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT coalesce(nullif(auth.role(), ''), 'anon') = ANY (p_roles) $$;`)
    checkBefore = psqlAt(db.port, null, { file: YANDEX_CHECK })
    prerequisite(db, YANDEX)
    psqlAt(db.port, null, { file: YANDEX })
    psqlAt(db.port, null, { file: YANDEX })
    // Учётка без прав суперпользователя; наследует выдачи роли authenticated (вызов osp_can), как учётка портала — права на всё.
    psqlAt(db.port, `
      CREATE ROLE work_probe NOLOGIN IN ROLE authenticated;
      GRANT USAGE ON SCHEMA public, auth, osp_private TO work_probe;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ${TABLES.map((t) => `public.${t}`).join(', ')} TO work_probe;`)
    sql(SEED)
  })
  after(() => db?.stop())

  it('.check.sql до миграции — FAIL, а не ошибка; после — все OK; повтор миграции безопасен', () => {
    assert.equal(lines(checkBefore).length, 11, checkBefore)
    assert.equal(checkBefore.split('\n').filter(Boolean).length, 11, 'только строки OK / FAIL')
    assert.match(checkBefore, /^FAIL /m)
    const out = internal(read(YANDEX_CHECK).replace(/;\s*$/, ''))
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(lines(out).filter((l) => l.startsWith('OK ')).length, 11, out)
  })

  it('правила проверки прав под одну учётку (migration/target/sql/rights-check-body.sql, строки 1–5): FORCE RLS, пропуск, обёртка политик, роли, отметка функций', () => {
    for (const t of TABLES) {
      assert.equal(sql(`select (relrowsecurity and relforcerowsecurity)::text from pg_class where oid = 'public.${t}'::regclass`), 'true', t)
      assert.equal(sql(`select count(*) from pg_policies where tablename = '${t}' and policyname = 'osp_internal'`), '1', t)
    }
    const wrap = /^ ?CASE WHEN \( SELECT osp_private\.bypass\(\) AS bypass\) THEN true ELSE \(\( SELECT osp_private\.role_in\(/
    const pol = JSON.parse(sql(`select json_agg(json_build_object('name', polname, 'qual', regexp_replace(pg_get_expr(polqual, polrelid), '\\s+', ' ', 'g'),
      'chk', regexp_replace(pg_get_expr(polwithcheck, polrelid), '\\s+', ' ', 'g'))) from pg_policy where polrelid in (${TABLES.map((t) => `'public.${t}'::regclass`).join(', ')}) and polname <> 'osp_internal'`))
    assert.equal(pol.length, 9)
    for (const p of pol) {
      assert.ok(wrap.test(p.qual ?? ' CASE WHEN ( SELECT osp_private.bypass() AS bypass) THEN true ELSE (( SELECT osp_private.role_in('), `${p.name}: ${p.qual}`)
      assert.ok(wrap.test(p.chk ?? ' CASE WHEN ( SELECT osp_private.bypass() AS bypass) THEN true ELSE (( SELECT osp_private.role_in('), `${p.name}: ${p.chk}`)
    }
    assert.equal(sql(`select count(*) from osp_meta.policy_roles where table_name in (${TABLES.map(lit).join(', ')})`), '9')
    assert.equal(sql(`select string_agg(proname || ':' || prosecdef::text || ':' || (coalesce(proconfig::text, '') ~ 'application_name=osp:internal')::text, ',' order by proname)
      from pg_proc where proname like 'tender\\_work\\_%'`),
      'tender_work_can_edit:false:false,tender_work_position_notes_touch:false:false,tender_work_rate_log_write:true:true,tender_work_rates_compute:false:false')
  })

  scenarios(ctx)

  it('откат: политик, триггеров и функций нет (остаётся пропуск служебных операций), записей о ролях нет, данные на месте; повтор безопасен', () => {
    const counts = TABLES.map((t) => sql(`select count(*) from public.${t}`))
    assert.ok(counts.every((c) => Number(c) > 0), counts.join())
    psqlAt(db.port, null, { file: ROLLBACK })
    psqlAt(db.port, null, { file: ROLLBACK })
    assert.deepEqual(TABLES.map((t) => sql(`select count(*) from public.${t}`)), counts, 'данные на месте')
    assert.equal(sql(`select string_agg(distinct polname, ',') from pg_policy where polrelid in (${TABLES.map((t) => `'public.${t}'::regclass`).join(', ')})`), 'osp_internal')
    assert.equal(sql(`select count(*) from osp_meta.policy_roles where table_name in (${TABLES.map(lit).join(', ')})`), '0')
    assert.equal(sql(`select count(*) from pg_trigger where tgname like 'tender\\_work\\_%' and not tgisinternal`), '0')
    assert.equal(sql(`select count(*) from pg_proc where proname like 'tender\\_work\\_%'`), '0')
    for (const t of TABLES) assert.equal(as(U.tender, `select count(*) from public.${t}`), '0', `${t}: вошедшему закрыто`)
    assert.equal(internal(`select count(*) from public.tender_work_rates`), counts[0], 'служебная операция читает')
    assert.match(psqlAt(db.port, null, { file: YANDEX_CHECK }), /^FAIL /m)
  })

  it('после отката миграция ложится снова: данные видны, расчёт и журнал работают, .check.sql — все OK', () => {
    const rates = sql('select count(*) from public.tender_work_rates')
    const log = Number(sql('select count(*) from public.tender_work_rate_log'))
    psqlAt(db.port, null, { file: YANDEX })
    const out = internal(read(YANDEX_CHECK).replace(/;\s*$/, ''))
    assert.doesNotMatch(out, /^FAIL/m, out)
    assert.equal(as(U.tender, `select count(*) from public.tender_work_rates`), rates)
    const r = JSON.parse(as(U.tender, `with i as (insert into public.tender_work_rates (tender_id, estimate_name, work_name, unit, price_input, input_value, volume_at_input)
      values ('${T1}', 'Основная смета', 'После отката', 'м2', 'total', 100, 3) returning *) select ${RATE} from i`))
    assert.deepEqual([r.price, r.total, r.ver, r.by], ['33.33', '100.00', 1, U.tender])
    assert.equal(Number(sql('select count(*) from public.tender_work_rate_log')), log + 1)
    assert.throws(() => as(U.view, `insert into public.tender_work_rates (tender_id, estimate_name, work_name, price_input, input_value) values ('${T1}', 'x', 'y', 'import', 1)`), /row-level security/)
  })
})
