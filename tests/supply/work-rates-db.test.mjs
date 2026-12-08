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
const LOG = `json_build_object('op', op, 'est', estimate_name, 'oldEst', old_estimate_name, 'name', work_name, 'oldPrice', old_price::text,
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

  it('файлы тендера: загрузка и удаление work_doc — только правка «Тендеров»', () => {
    const src = read(file('server', 'osp-api', 'src', 'routes', 's3Presign.js'))
    assert.match(src, /tenders: \{\s*work_doc: \[\['tenders', 'edit'\]\],\s*\},/)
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

    it('import — как цена; запись одного work_price без способа ввода — тоже import, точная цена и сумма сбрасываются', () => {
      const a = tender(editor, { name: 'Демонтаж ограждения', input: 'import', value: 99.99, volume: 10 })
      assert.deepEqual([a.input, a.price, a.exact, a.total], ['import', '99.99', '99.99', '999.90'])
      const b = tender(editor, { name: 'Только цена', price: 123.45 })
      assert.deepEqual([b.input, b.value, b.price, b.exact, b.total, b.volume], ['import', '123.45', '123.45', null, null, null])
      const c = tender(editor, { name: 'Import только цена', input: 'import', price: 55 })
      assert.deepEqual([c.input, c.value, c.price], ['import', '55.00', '55.00'])
      // Цену на строке с суммой правят напрямую — строка становится import, расчёт сброшен; ввод суммы снова считает.
      const row = rateBy(`id = '${S.a}'`)
      const direct = upd(editor, S.a, 'work_price = 77.7')
      assert.deepEqual([direct.input, direct.value, direct.price, direct.exact, direct.total, direct.volume, direct.ver], ['import', '77.70', '77.70', null, null, null, row.ver + 1])
      const again = upd(editor, S.a, `price_input = 'total', input_value = 100000, volume_at_input = 3`)
      assert.deepEqual([again.input, again.price, again.total, again.ver], ['total', '33333.33', '100000.00', row.ver + 2])
    })

    it('отказы: сумма при нулевом, пустом и отрицательном объёме, нулевая и отрицательная цена, меньше копейки, прямая цена нуль — строка не пишется', () => {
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
        assert.match(e.message, /должны быть больше нуля/)
      }
      for (const f of [{ input: 'unit', value: 0.004, volume: 2 }, { input: 'total', value: 0.01, volume: 100 }]) {
        const e = attempt({ name: `Меньше копейки ${f.input}`, ...f })
        assert.deepEqual([e.code, e.hint, e.message], ['23514', 'work_value', 'Цена за единицу выходит меньше копейки'], f.input)
      }
      for (const price of [0, -1, null]) {
        const e = attempt({ name: `Прямая цена ${price}`, price })
        assert.deepEqual([e.code, e.hint, e.message], ['23514', 'work_value', 'Цена должна быть больше нуля'], String(price))
      }
      // Способ ввода — только unit | total | import: правка одного поля price_input другим значением не проходит.
      const bad = runVerbose(ctx().port(), `update public.tender_work_rates set price_input = 'x' where id = '${S.a}'`)
      assert.equal(bad.ok, false)
      assert.match(bad.message, /tender_work_rates_price_input_check/)
      assert.equal(runVerbose(ctx().port(), `insert into public.tender_work_rates (tender_id, estimate_name, work_name, price_input, input_value, work_price) values ('${T1}', '  ', 'Позиция', 'unit', 1, 1)`).ok, false, 'пустое имя ВОР')
      assert.equal(runVerbose(ctx().port(), `insert into public.tender_work_rates (tender_id, estimate_name, work_name, price_input, input_value, work_price) values ('${T1}', 'Основная смета', '   ', 'unit', 1, 1)`).ok, false, 'пустое наименование')
      assert.equal(count('tender_work_rates'), before, 'ни одна строка не записана')
    })

    it('row_version растёт при каждой записи, updated_by — тот, кто правил; пустая правка версию тоже поднимает', () => {
      const r = tender(editor, { name: 'Версия строки', input: 'unit', value: 10, volume: 2 })
      assert.deepEqual([r.ver, r.by], [1, U.tender])
      const first = upd(editor, r.id, 'input_value = 11')
      const second = ctx().as(U.admin, `with u as (update public.tender_work_rates set input_value = 12 where id = '${r.id}' returning *) select ${RATE} from u`)
      assert.deepEqual([first.ver, first.price, first.total], [2, '11.00', '22.00'])
      const sec = JSON.parse(second)
      assert.deepEqual([sec.ver, sec.price, sec.total, sec.by], [3, '12.00', '24.00', U.admin])
      assert.equal(upd(editor, r.id, `unit = 'м²'`).ver, 4)
      assert.equal(rateBy(`id = '${r.id}'`).price, '12.00', 'смена единицы цену не трогает')
      assert.equal(ctx().sql(`select (updated_at > created_at)::text from public.tender_work_rates where id = '${r.id}'`), 'true')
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
      // Upsert страницы по ключу позиции меняет ту же строку; наименование остаётся первым написанием, пока клиент его не перепишет.
      const id = ctx().sql(`with u as (insert into public.tender_work_rates (tender_id, estimate_name, work_name, unit, price_input, input_value, volume_at_input)
          values ('${T1}', 'Основная смета', 'МОНТАЖ  откосов', 'м²', 'unit', 500, 2)
          on conflict (tender_id, estimate_name, work_key, unit_key) do update set price_input = excluded.price_input, input_value = excluded.input_value,
            volume_at_input = excluded.volume_at_input returning id) select id from u`)
      assert.equal(id, S.a)
      const up = rateBy(`id = '${S.a}'`)
      assert.deepEqual([up.name, up.price, up.total], ['Монтаж  откосов', '500.00', '1000.00'])
      assert.equal(count('tender_work_rates', `tender_id = '${T1}' and work_key = '${a.wkey}' and unit_key = 'м2' and estimate_name = 'Основная смета'`), '1')
    })

    it('журнал: вставка, правка и удаление — кто, было и стало; пустая правка записи не даёт; журнал переживает удаление строки', () => {
      const r = tender(editor, { name: 'Журналируемая работа', est: 'ВОР журнала', unit: 'шт', input: 'unit', value: 100, volume: 5 })
      upd(editor, r.id, 'input_value = 150')
      ctx().as(U.admin, `update public.tender_work_rates set price_input = 'total', input_value = 1000, volume_at_input = 5 where id = '${r.id}'`)
      const noop = count('tender_work_rate_log', `rate_id = '${r.id}'`)
      upd(editor, r.id, 'work_name = work_name')
      assert.equal(count('tender_work_rate_log', `rate_id = '${r.id}'`), noop, 'правка без изменения цены — без записи')
      upd(editor, r.id, `estimate_name = 'ВОР журнала 2'`)
      editor(`delete from public.tender_work_rates where id = '${r.id}'`)
      assert.equal(count('tender_work_rates', `id = '${r.id}'`), '0')
      const log = logOf(r.id)
      assert.deepEqual(log.map((l) => l.op), ['insert', 'update', 'update', 'update', 'delete'])
      assert.deepEqual([log[0].oldPrice, log[0].newPrice, log[0].newInput, log[0].by, log[0].byName], [null, '100.00', 'unit', U.tender, 'Тендеров Т. Т.'])
      assert.deepEqual([log[1].oldPrice, log[1].newPrice, log[1].oldInput, log[1].newInput, log[1].by], ['100.00', '150.00', 'unit', 'unit', U.tender])
      assert.deepEqual([log[2].oldPrice, log[2].newPrice, log[2].oldInput, log[2].newInput, log[2].oldTotal, log[2].newTotal, log[2].by, log[2].byName],
        ['150.00', '200.00', 'unit', 'total', '750.00', '1000.00', U.admin, 'Админов А. А.'])
      assert.match(log[2].newExact, /^200(\.0+)?$/)
      assert.deepEqual([log[3].op, log[3].est, log[3].oldEst], ['update', 'ВОР журнала 2', 'ВОР журнала'], 'перенос на другое имя ВОР виден в журнале')
      assert.deepEqual([log[4].op, log[4].oldPrice, log[4].newPrice, log[4].by, log[4].name], ['delete', '200.00', null, U.tender, 'Журналируемая работа'])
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
      assert.deepEqual([again.comment, again.ver, again.by], ['Пересмотрено', 2, U.admin])
      // Другая единица или другой тендер — другая позиция.
      put('Монтаж  откосов', 'м', { comment: 'Погонные метры' })
      noteUpsert(editor, T3, 'Монтаж  откосов', 'м2', { comment: 'Другой тендер' })
      assert.equal(count('tender_work_position_notes', `work_key = '${n.wkey}'`), '3')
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
    assert.throws(() => as(U.view, `insert into public.tender_work_rates (tender_id, estimate_name, work_name, price_input, work_price) values ('${T1}', 'x', 'y', 'import', 1)`), /row-level security/)
  })
})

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
    assert.throws(() => as(U.view, `insert into public.tender_work_rates (tender_id, estimate_name, work_name, price_input, work_price) values ('${T1}', 'x', 'y', 'import', 1)`), /row-level security/)
  })
})
