// Защищённые колонки контрагентов в шлюзе данных /api/db (этап 2 «Контур.Фокус», шаг A2):
// focus_data, focus_report_date, focus_imported_at, ogrn, full_name таблицы counterparties не читаются и не пишутся обычными путями шлюза
// ни у кого — сотрудник, администратор, подрядчик, учётка с регистрации, аноним — и независимо от режима проверки разделов.
//   • список (src/data/db-protected-columns.json) проверяется при загрузке; перечень базовых колонок сверяется со схемой и миграциями;
//   • чтение: колонка в select (псевдоним, приведение, json-путь), в фильтрах (прямых, вложенных, внутри or/and/not), в order, columns,
//     on_conflict; «*» и вложенный «*» переписываются в явный перечень; запрос без защищённых колонок проходит как раньше;
//   • запись: ключ тела (объект или любой элемент массива); return=representation без select получает проекцию;
//   • шлюз целиком: все роли, оба режима разделов; до PostgREST отказанный запрос не доходит;
//   • самопроверка: при пустом списке (и при списке без одной колонки) известный плохой запрос проходит — тест умеет падать;
//   • другие пути: серверные запросы к counterparties не отдают строку целиком, функции шлюза не возвращают строки контрагентов.
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SECRET, userToken, projectKey } from './lib/tokens.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SERVER = path.join(ROOT, 'server', 'osp-api')
const skip = fs.existsSync(path.join(SERVER, 'node_modules', 'jose')) ? false : 'нет зависимостей: npm ci --prefix server/osp-api'
const lib = (name) => import(path.join(SERVER, 'src', 'lib', name))
const readData = (name) => JSON.parse(fs.readFileSync(path.join(SERVER, 'src', 'data', name), 'utf8'))

const PROTECTED = ['focus_data', 'focus_report_date', 'focus_imported_at', 'ogrn', 'full_name']
const GATEWAY_SECRET = 'internal-gateway-secret-0123456789-abcdefghij'
const SUPABASE_URL = 'https://testproject.supabase.co'

// ── Известные плохие запросы: «{c}» — любая из пяти защищённых колонок ───────────────────────────────────────────────────────
// Верхняя таблица counterparties.
const BAD_ROOT = [
  'select=id,{c}', 'select={c}', 'select=id,alias:{c}', 'select=id,{c}::text', 'select=id,{c}->a', 'select=id,{c}->>a', 'select=x:{c}->a->>b::text',
  'select=id&{c}=eq.1', 'select=id&{c}=is.null', 'select=id&{c}=not.is.null', 'select=id&{c}->>a=eq.1', 'select=id&{c}=in.(1,2)',
  'select=id&or=({c}.eq.1,name.eq.x)', 'select=id&or=(name.eq.x,{c}.eq.1)', 'select=id&or=(name.eq.x,and(inn.eq.1,{c}.eq.2))',
  'select=id&and=(name.eq.x,or({c}.eq.1,inn.eq.2))', 'select=id&not.or=({c}.eq.1)', 'select=id&not.and=(name.eq.x,{c}.eq.1)',
  'select=id&or=({c}->>a.eq.1)', 'select=id&or=(name.in.(a,b),not.and(inn.eq.1,{c}.is.null))',
  'select=id&order={c}', 'select=id&order=name.asc,{c}.desc', 'select=id&order={c}.desc.nullslast', 'select=id&order={c}->>a.asc',
  'select=id&columns=name,{c}', 'select=id&on_conflict={c}',
  'select=id&select={c}',
]
// Связь counterparties в другой таблице: под своим именем, псевдонимом, с подсказкой, разворотом, на любой вложенности.
const BAD_EMBED = [
  'select=id,counterparties({c})', 'select=id,winner:counterparties!winner_counterparty_id({c})', 'select=id,...counterparties({c})',
  'select=id,tender_winners(counterparties(id,{c}))', 'select=id,counterparties!inner(id,x:{c})',
  'select=id,counterparties(id)&counterparties.{c}=eq.1', 'select=id,winner:counterparties!winner_counterparty_id(id)&winner.{c}=eq.1',
  'select=id,tender_winners(counterparties(id))&tender_winners.counterparties.{c}->>a=eq.1',
  'select=id,counterparties(id)&counterparties.order={c}', 'select=id,counterparties(id)&order=counterparties({c})',
  'select=id,winner:counterparties(id)&winner.order=name,{c}.desc',
  'select=id,counterparties(id)&counterparties.or=({c}.eq.1)', 'select=id,counterparties(id)&or=(counterparties.{c}.eq.1)',
  'select=id,winner:counterparties(id)&or=(id.eq.1,and(winner.{c}.is.null))', 'select=id,counterparties(id)&counterparties.not.or=({c}.eq.1)',
]
const fill = (templates, column) => templates.map((t) => t.replaceAll('{c}', column))
const everyBad = (templates) => PROTECTED.flatMap((c) => fill(templates, c).map((q) => [c, q]))

const CFG_RAW = readData('db-protected-columns.json')
const EXPLICIT = CFG_RAW.tables.counterparties.columns.join(',')

describe('защищённые колонки: список', { skip }, () => {
  it('в настоящем списке — ровно пять колонок контрагентов, перечень «*» не пересекается с ними', async () => {
    const { loadProtectedColumns } = await lib('dbProtectedColumns.js')
    const cfg = loadProtectedColumns()
    assert.deepEqual([...cfg.tables.keys()], ['counterparties'])
    assert.deepEqual([...cfg.tables.get('counterparties').protected].sort(), [...PROTECTED].sort())
    for (const c of PROTECTED) assert.ok(!cfg.tables.get('counterparties').columns.includes(c), c)
    assert.ok(cfg.tables.get('counterparties').columns.includes('id'))
  })

  it('список проверяется при загрузке: повтор, пересечение, не имя — ошибка', async () => {
    const { validateProtectedColumns } = await lib('dbProtectedColumns.js')
    const t = (over) => ({ tables: { counterparties: { protected: ['ogrn'], columns: ['id', 'name'], ...over } } })
    assert.doesNotThrow(() => validateProtectedColumns(t({})))
    assert.doesNotThrow(() => validateProtectedColumns({ tables: {} }))
    assert.throws(() => validateProtectedColumns(null), /tables/)
    assert.throws(() => validateProtectedColumns({ tables: [] }), /tables/)
    assert.throws(() => validateProtectedColumns(t({ protected: [] })), /protected/)
    assert.throws(() => validateProtectedColumns(t({ columns: [] })), /columns/)
    assert.throws(() => validateProtectedColumns(t({ protected: ['ogrn', 'ogrn'] })), /повтор/)
    assert.throws(() => validateProtectedColumns(t({ columns: ['id', 'ogrn'] })), /ogrn/)
    assert.throws(() => validateProtectedColumns(t({ protected: ['OGRN'] })), /строчными/)
    assert.throws(() => validateProtectedColumns(t({ protected: ['og rn'] })), /строчными/)
    assert.throws(() => validateProtectedColumns({ tables: { Counterparties: { protected: ['ogrn'], columns: ['id'] } } }), /строчными/)
  })

  // Перечень «*» должен совпадать с колонками, которые есть в базе: лишняя (опечатка) ломает каждый «*» ответом PostgREST «колонки нет»,
  // а пропущенная (новая миграция) молча пропадает из ответа. Пять защищённых до миграции A1 в схеме ещё нет — это не ошибка.
  it('перечень базовых колонок сверен со схемой прода и миграциями базы Яндекса (дрейф ловится)', () => {
    const schema = fs.readFileSync(path.join(ROOT, 'migration', 'schema', 'prod-schema.sql'), 'utf8')
    const body = /CREATE TABLE public\.counterparties \(\n([\s\S]*?)\n\);/.exec(schema)[1]
    const db = new Set(body.split('\n').map((l) => l.trim()).filter((l) => l && !/^(CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN)\b/i.test(l)).map((l) => l.split(/\s+/)[0]))
    assert.ok(db.has('id') && db.has('deleted_at'), 'таблица из схемы прочитана')
    const dir = path.join(ROOT, 'migration', 'yandex')
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql') && !f.endsWith('.check.sql')).sort()) {
      const sql = fs.readFileSync(path.join(dir, file), 'utf8')
      for (const stmt of sql.matchAll(/ALTER TABLE\s+(?:ONLY\s+)?(?:IF EXISTS\s+)?public\.counterparties\b([^;]*);/gi)) {
        for (const m of stmt[1].matchAll(/ADD COLUMN\s+(?:IF NOT EXISTS\s+)?"?([a-z_][a-z0-9_]*)"?/gi)) db.add(m[1].toLowerCase())
        for (const m of stmt[1].matchAll(/DROP COLUMN\s+(?:IF EXISTS\s+)?"?([a-z_][a-z0-9_]*)"?/gi)) db.delete(m[1].toLowerCase())
      }
    }
    const listed = new Set([...CFG_RAW.tables.counterparties.columns, ...PROTECTED])
    assert.deepEqual([...db].filter((c) => !listed.has(c)), [], 'новая колонка counterparties: внесите её в columns или protected (db-protected-columns.json)')
    assert.deepEqual(CFG_RAW.tables.counterparties.columns.filter((c) => !db.has(c)), [], 'в перечне колонка, которой нет в базе: «*» ответит ошибкой')
  })
})

describe('защищённые колонки: запрос к шлюзу (guardQuery, guardBody)', { skip }, () => {
  let g
  let cfg
  const EMPTY = () => g.validateProtectedColumns({ tables: {} })
  const q = (cfgx, rawQuery, { kind = 'table', name = 'counterparties', method = 'GET', prefer = '' } = {}) => g.guardQuery(cfgx, { kind, name, method, rawQuery, prefer })
  const closed = (r) => Boolean(r.denied || r.error)
  before(async () => {
    g = await lib('dbProtectedColumns.js')
    cfg = g.loadProtectedColumns()
  })

  it('колонка в select, фильтрах, order, columns и on_conflict верхней таблицы — отказ (все пять колонок, все пути)', () => {
    let n = 0
    for (const [c, query] of everyBad(BAD_ROOT)) {
      const r = q(cfg, query)
      assert.ok(closed(r), `${c}: ${query} → ${JSON.stringify(r)}`)
      n += 1
    }
    assert.ok(n >= 100)
  })

  it('связанная counterparties в любой таблице (псевдоним, подсказка, разворот, вложенность) — те же отказы', () => {
    for (const [c, query] of everyBad(BAD_EMBED)) {
      for (const name of ['tenders', 'tender_counterparties', 'contract_counterparties']) {
        const r = q(cfg, query, { name })
        assert.ok(closed(r), `${name}/${c}: ${query} → ${JSON.stringify(r)}`)
      }
      // Запись с представлением в другую таблицу — тот же select.
      assert.ok(closed(q(cfg, query, { name: 'tenders', method: 'PATCH', prefer: 'return=representation' })), query)
      // Функция с select по результату — тот же разбор связей.
      assert.ok(closed(q(cfg, query, { kind: 'rpc', name: 'some_fn', method: 'GET' })), query)
    }
  })

  it('«*» верхней и вложенной counterparties — явный перечень базовых колонок; остальной адрес не тронут', () => {
    const base = `select=${EXPLICIT}`
    assert.equal(q(cfg, 'select=*').rawQuery, base)
    assert.equal(q(cfg, '').rawQuery, base, 'без select — тоже')
    assert.equal(q(cfg, 'select=').rawQuery, base, 'пустой select')
    assert.equal(q(cfg, 'select=*&order=name.asc,id.asc&limit=1000&offset=0').rawQuery, `${base}&order=name.asc,id.asc&limit=1000&offset=0`)
    assert.equal(q(cfg, 'order=name&select=*&id=in.(a,b)').rawQuery, `order=name&${base}&id=in.(a,b)`, 'select — на месте')
    assert.equal(q(cfg, 'select=*,counterparty_contacts (id, full_name, position, phone, email)').rawQuery,
      `${base},counterparty_contacts(id,full_name,position,phone,email)`, 'страница реестра: контакты — отдельная таблица, их full_name не защищён')
    assert.equal(q(cfg, 'select=id,*').rawQuery, base, 'уже названная колонка не повторяется')
    assert.equal(q(cfg, 'select=name,*').rawQuery, `select=name,${CFG_RAW.tables.counterparties.columns.filter((c) => c !== 'name').join(',')}`)
    const nested = (query, name = 'tenders') => q(cfg, query, { name }).rawQuery
    assert.equal(nested('select=*,counterparties(*)'), `select=*,counterparties(${EXPLICIT})`, 'верхняя «*» у не защищённой таблицы остаётся')
    assert.equal(nested('select=id,winner:counterparties!winner_counterparty_id(*)'), `select=id,winner:counterparties!winner_counterparty_id(${EXPLICIT})`)
    assert.equal(nested('select=id,...counterparties(*)'), `select=id,...counterparties(${EXPLICIT})`)
    assert.equal(nested('select=id,tender_winners(scope_note,counterparties(*))'), `select=id,tender_winners(scope_note,counterparties(${EXPLICIT}))`)
    assert.equal(nested('select=id,counterparties(*,counterparty_contacts(*))'), `select=id,counterparties(${EXPLICIT},counterparty_contacts(*))`, 'у контактов «*» остаётся')
    assert.equal(nested('select=id,counterparties(*)&order=name.asc&limit=5'), `select=id,counterparties(${EXPLICIT})&order=name.asc&limit=5`)
    // Адрес с кодированием: select найден по раскодированному имени.
    assert.equal(q(cfg, '%73elect=%2A&order=name').rawQuery, `${base}&order=name`)
  })

  it('ответ записи (return=representation, в том числе DELETE) без select получает проекцию; без представления адрес не меняется', () => {
    for (const method of ['POST', 'PATCH', 'DELETE']) {
      assert.equal(q(cfg, 'id=eq.x', { method, prefer: 'return=representation' }).rawQuery, `id=eq.x&select=${EXPLICIT}`, method)
      assert.equal(q(cfg, '', { method, prefer: 'resolution=merge-duplicates, Return = Representation' }).rawQuery, `select=${EXPLICIT}`, `${method}: регистр и пробелы`)
      assert.equal(q(cfg, 'select=*', { method, prefer: 'return=representation' }).rawQuery, `select=${EXPLICIT}`, method)
      assert.equal(q(cfg, 'id=eq.x', { method, prefer: 'return=minimal' }).rawQuery, 'id=eq.x', method)
      assert.equal(q(cfg, 'id=eq.x', { method, prefer: '' }).rawQuery, 'id=eq.x', method)
      assert.ok(closed(q(cfg, 'select=ogrn', { method, prefer: 'return=representation' })), method)
      assert.ok(closed(q(cfg, 'id=eq.x&ogrn=is.null', { method, prefer: 'return=minimal' })), `${method}: условие по колонке и без представления`)
    }
    // Запись в другую таблицу со вложенной counterparties(*) — как чтение.
    assert.equal(q(cfg, 'select=*,counterparties(*)', { name: 'tenders', method: 'POST', prefer: 'return=representation' }).rawQuery, `select=*,counterparties(${EXPLICIT})`)
  })

  it('запрос без защищённых колонок проходит как раньше — тот же адрес, байт в байт', () => {
    const same = [
      ['select=id,name,inn&order=name.asc,id.asc&limit=5', {}],
      ['select=id,name&name=ilike.*%D0%A1%D1%82%D1%80%D0%BE%D0%B9*&or=(status.eq.active,status.eq.limited)&id=in.(a,b)', {}],
      ['select=id,counterparty_contacts(id,full_name,phone)&counterparty_contacts.full_name=ilike.*a*&counterparty_contacts.order=full_name', {}],
      ['select=id,vat_rate,vat_exempt,registered_via,counterparty_number&deleted_at=is.null', {}],
      ['select=id&columns=name,inn&on_conflict=inn', { method: 'POST' }],
      ['select=id,name', { method: 'PATCH', prefer: 'return=representation' }],
      ['id=eq.x', { method: 'DELETE' }],
      // Колонки с теми же именами в других таблицах — не защищены.
      ['select=id,full_name&full_name=ilike.*x*&order=full_name&or=(full_name.eq.a,ogrn.eq.b)', { name: 'user_roles' }],
      ['select=id,objects(name),counterparties(id,name,inn)&order=id.desc&limit=1', { name: 'tenders' }],
      ['select=id,counterparties(id,name)&objects.full_name=eq.x&counterparties.name=ilike.*a*&counterparties.order=name', { name: 'tenders' }],
      ['select=id,contacts(full_name)&contacts.full_name=eq.x&or=(contacts.full_name.eq.y)', { name: 'tenders' }],
      ['select=id,tender_counterparties(id,counterparties(id,name))', { name: 'tenders' }],
      ['select=full_name&ogrn=eq.1', { kind: 'rpc', name: 'fn' }],
      ['select=*', { name: 'tenders' }],
    ]
    for (const [query, opts] of same) {
      const r = q(cfg, query, opts)
      assert.deepEqual(r, { rawQuery: query }, query)
    }
    // Адрес без упоминания counterparties разбор вообще не трогает — даже непонятный select отдаёт PostgREST.
    assert.deepEqual(q(cfg, 'select=a(b', { name: 'tenders' }), { rawQuery: 'select=a(b' })
  })

  it('непонятный select или условие у защищённой таблицы — 400, а не пропуск', () => {
    for (const query of ['select=id,(x)', 'select=id,a(b', 'select=id)', 'select=a::int(id)', 'select=id,ogrn.count()']) assert.ok(q(cfg, query).error, query)
    for (const query of ['select=id,counterparties(id', 'select=a::int(id),counterparties(id)', 'select=id,counterparties(id))']) assert.ok(q(cfg, query, { name: 'tenders' }).error, query)
    assert.ok(q(cfg, 'select=id&or=name.eq.x').error, 'or без скобок')
    assert.ok(q(cfg, 'select=id&or=(name.eq.x').error, 'не закрыта скобка')
    assert.ok(q(cfg, 'select=id&order=name,(').error, 'order')
  })

  it('тело записи: ключ любой из пяти колонок в объекте или в любом элементе массива — отказ; чужие ключи и пустое тело — можно', () => {
    const b = (name, body, over = {}) => g.guardBody(cfg, { kind: 'table', name, method: 'POST', body: Buffer.from(body), contentType: 'application/json', ...over })
    for (const c of PROTECTED) {
      assert.match(b('counterparties', JSON.stringify({ name: 'x', [c]: null })), new RegExp(c), c)
      assert.match(b('counterparties', JSON.stringify([{ name: 'a' }, { name: 'b' }, { [c]: 1 }])), new RegExp(c), `${c}: третий элемент массива`)
      assert.match(b('counterparties', JSON.stringify({ [`${c}`.toUpperCase()]: 1 })), new RegExp(c, 'i'), `${c}: регистр`)
      assert.match(b('counterparties', `{"na\\u006de":1,"${c.replace('_', '\\u005f')}":1}`), /колонка/, `${c}: экранирование`)
    }
    assert.equal(b('counterparties', JSON.stringify([{ name: 'a', inn: '1', vat_exempt: false }, { name: 'b' }])), null)
    assert.equal(b('counterparties', ''), null, 'пустое тело')
    assert.equal(b('tenders', JSON.stringify({ ogrn: '1', full_name: 'x', focus_data: {} })), null, 'другая таблица')
    assert.equal(b('counterparties', JSON.stringify({ ogrn: 1 }), { kind: 'rpc' }), null, 'у функции тело — это аргументы')
    assert.equal(b('counterparties', JSON.stringify({ ogrn: 1 }), { method: 'GET' }), null)
    for (const bad of ['name,ogrn\nx,1', 'не json', '{"a":', 'null', '"ogrn"', '[1]', '[[{"ogrn":1}]]']) assert.ok(b('counterparties', bad), bad)
    assert.match(b('counterparties', JSON.stringify({ name: 'x' }), { contentType: 'text/csv' }), /только JSON/, 'CSV называет колонки заголовком')
    assert.match(b('counterparties', 'name=x&ogrn=1', { contentType: 'application/x-www-form-urlencoded' }), /только JSON/)
    assert.equal(b('counterparties', '{"name":"x"}', { contentType: 'application/json; charset=utf-8' }), null)
    // PATCH и DELETE с телом — как POST.
    assert.ok(b('counterparties', '{"ogrn":"1"}', { method: 'PATCH' }))
    assert.ok(b('counterparties', '{"ogrn":"1"}', { method: 'DELETE' }))
  })

  // Проверка, которая не может упасть, бесполезна: на пустом списке известный плохой запрос проходит, на списке без колонки — именно её запросы.
  it('самопроверка: при пустом списке защищённых колонок проверка пропускает известные плохие запросы; список без колонки — запросы этой колонки', () => {
    const empty = EMPTY()
    const bad = [...everyBad(BAD_ROOT), ...everyBad(BAD_EMBED).map(([c, query]) => [c, query, 'tenders'])]
    for (const [c, query, name] of bad) {
      const r = q(empty, query, name ? { name } : {})
      // Пустой список: ни отказа, ни ошибки, адрес не переписан.
      assert.deepEqual(r, { rawQuery: query }, `${c}: ${query}`)
    }
    assert.deepEqual(q(empty, 'select=*'), { rawQuery: 'select=*' }, '«*» без списка не раскрывается')
    assert.deepEqual(q(empty, 'id=eq.x', { method: 'PATCH', prefer: 'return=representation' }), { rawQuery: 'id=eq.x' })
    assert.equal(g.guardBody(empty, { kind: 'table', name: 'counterparties', method: 'POST', body: Buffer.from('{"focus_data":{}}'), contentType: 'application/json' }), null)
    // Тот же набор на настоящем списке — отказ у каждой строки (проверка не пуста).
    for (const [c, query, name] of bad) assert.ok(closed(q(cfg, query, name ? { name } : {})), `${c}: ${query}`)

    // Список, из которого вынута одна колонка: запросы именно этой колонки уходят в PostgREST — тест на каждую колонку способен упасть.
    for (const column of PROTECTED) {
      const t = CFG_RAW.tables.counterparties
      const minus = g.validateProtectedColumns({ tables: { counterparties: { protected: PROTECTED.filter((c) => c !== column), columns: t.columns } } })
      const leaks = fill(BAD_ROOT, column).filter((query) => !closed(q(minus, query)))
      assert.ok(leaks.length >= 20, `${column}: без неё в списке пропускается ${leaks.length} запросов`)
      assert.ok(!closed(q(minus, `select=id,${column}`)), column)
      assert.equal(g.guardBody(minus, { kind: 'table', name: 'counterparties', method: 'POST', body: Buffer.from(JSON.stringify({ [column]: 1 })), contentType: 'application/json' }), null, column)
      // Остальные четыре колонки по-прежнему закрыты.
      for (const other of PROTECTED.filter((c) => c !== column)) assert.ok(closed(q(minus, `select=id,${other}`)), `${column}/${other}`)
    }
  })

  it('проверка не знает про роли и режимы: у неё нет такого входа', () => {
    assert.equal(g.guardQuery.length, 2, 'guardQuery(cfg, { kind, name, method, rawQuery, prefer }) — без роли, прав и режима')
    assert.equal(g.guardBody.length, 2)
    assert.match(g.guardQuery.toString(), /^function guardQuery\(cfg, \{ kind, name, method, rawQuery = '', prefer = '' \}\)/)
    assert.doesNotMatch(g.guardQuery.toString(), /\b(?:rights|role|admin|mode|modes|contractor)\b/)
  })
})

describe('защищённые колонки: шлюз /api/db, все роли и режимы разделов', { skip }, () => {
  let Fastify
  let registerDbGateway
  let rightsFromRow
  let guard
  let seen
  let app
  let logs

  const U = {
    admin: '11111111-1111-4111-8111-111111111111',
    editor: '22222222-2222-4222-8222-222222222222', // сотрудник с правом «Контрагенты»: правка
    guest: '33333333-3333-4333-8333-333333333333',  // одобрен, прав нет
    contractor: '44444444-4444-4444-8444-444444444444', // подрядчик от администратора
    self: '55555555-5555-4555-8555-555555555555',  // учётка с регистрации на сайте
  }
  const ROWS = {
    [U.admin]: { role: 'admin', is_approved: true, perms: {} },
    [U.editor]: { role: 'lawyer', is_approved: true, perms: { counterparties: [true, true] } },
    [U.guest]: { role: 'guest', is_approved: true, perms: {} },
    [U.contractor]: { role: 'contractor', counterparty_id: 'c0000000-0000-4000-8000-000000000001', is_approved: true, perms: {} },
    [U.self]: { role: 'contractor', counterparty_id: 'c0000000-0000-4000-8000-000000000002', is_approved: true, perms: {} },
  }
  const ALL = ['select', 'insert', 'update', 'delete']
  const ALLOW = {
    tables: {
      counterparties: { anon: ['select'], authenticated: ALL },
      tenders: { anon: ['select'], authenticated: ALL },
      tender_counterparties: { authenticated: ALL },
      tender_winners: { anon: ['select'], authenticated: ALL },
      contract_counterparties: { authenticated: ALL },
      objects: { anon: ['select'], authenticated: ALL },
    },
    rpc: {},
  }
  // Подрядчик, которому (по ошибке будущей правки списка) открыли и counterparties: защищённые колонки закрыты и тогда.
  const CONTRACTOR_ALLOW = { tables: { counterparties: { authenticated: ['select', 'update'] }, tenders: { authenticated: ['select'] } }, rpc: {} }
  const MAP = readData('db-sections.json')

  async function makeApp({ readReference = 'enforce', write = 'enforce', protectedColumns = undefined } = {}) {
    await app?.close()
    logs = []
    // Уровень warn: журнал запросов (с адресом) не пишется, остаются только предупреждения шлюза.
    app = Fastify({ logger: { level: 'warn', stream: { write: (l) => logs.push(String(l)) } } })
    registerDbGateway(app, {
      config: { dbGateway: { upstream: 'http://upstream.invalid' }, auth: {} },
      gatewayOn: true, allow: ALLOW, mint: async () => 'internal-token', contractorAllow: CONTRACTOR_ALLOW, sectionMap: MAP,
      security: { dbSectionsWrite: write, dbSectionsReadReference: readReference }, protectedColumns,
      sectionRights: { get: async (id) => rightsFromRow(ROWS[id] || null) },
      principal: {
        resolve: async (request) => {
          const id = request.headers['x-test-user']
          return id ? { kind: 'user', user: { id, email: '' }, roleRow: { self_registered: id === U.self } } : { kind: 'anon' }
        },
      },
      fetch: async (url, init = {}) => {
        seen.push({ url: url.replace('http://upstream.invalid', ''), method: init.method, body: init.body ? Buffer.from(init.body).toString('utf8') : '' })
        return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    await app.ready()
  }
  const call = (who, method, url, { body, headers = {} } = {}) => app.inject({
    method, url, payload: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    headers: { ...(who ? { 'x-test-user': U[who] } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
  })

  before(async () => {
    Fastify = (await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))).default
    ;({ registerDbGateway } = await import(path.join(SERVER, 'src', 'routes', 'dbGateway.js')))
    ;({ rightsFromRow } = await lib('sectionRights.js'))
    guard = await lib('dbProtectedColumns.js')
  })
  after(async () => { await app?.close() })
  beforeEach(async () => {
    seen = []
    await makeApp()
  })

  // Роли, которым /api/db вообще доходит до проверки колонок: учётка с регистрации режется раньше своим коротким списком.
  const ROLES = ['admin', 'editor', 'guest', 'contractor', null]
  const sample = (templates) => PROTECTED.flatMap((c) => fill(templates, c))

  it('чтение защищённой колонки — отказ в формате шлюза у каждой роли; до PostgREST не доходит', async () => {
    for (const who of ROLES) {
      for (const query of sample(BAD_ROOT)) {
        const res = await call(who, 'GET', `/api/db/counterparties?${query}`)
        assert.equal(res.statusCode, who ? 403 : 401, `${who}: ${query} → ${res.body}`)
        assert.deepEqual(Object.keys(res.json()).sort(), ['code', 'details', 'hint', 'message'])
        assert.equal(res.json().code, '42501')
        assert.match(res.json().message, /^permission denied: counterparties \(/)
      }
      for (const query of sample(BAD_EMBED)) {
        const res = await call(who, 'GET', `/api/db/tenders?${query}`)
        assert.equal(res.statusCode, who ? 403 : 401, `${who}: ${query}`)
      }
    }
    assert.equal(seen.length, 0)
    // Учётка с регистрации: counterparties для неё нет вовсе (её список), защищённые колонки до проверки не доходят.
    for (const query of ['select=ogrn', 'select=*', 'select=id,focus_data']) {
      const res = await call('self', 'GET', `/api/db/counterparties?${query}`)
      assert.ok([403, 404].includes(res.statusCode), query)
    }
    assert.equal(seen.length, 0)
  })

  it('режим отчётности разделов («log») защиту колонок не отключает: пропуск по правам есть, отказ по колонке остаётся', async () => {
    await makeApp({ readReference: 'log', write: 'log' })
    // Без прав на раздел справочник в режиме log читается (пропуск и строка журнала) …
    const free = await call('guest', 'GET', '/api/db/counterparties?select=id,name')
    assert.equal(free.statusCode, 200)
    assert.equal(seen.length, 1)
    seen.length = 0
    // … но защищённая колонка закрыта и у него, и у администратора, и у владельца права на раздел.
    for (const who of ['guest', 'editor', 'admin']) {
      for (const query of ['select=ogrn', 'select=id,focus_data->company', 'select=id&full_name=eq.x', 'select=id&order=focus_imported_at',
        'select=id&or=(name.eq.a,focus_report_date.is.null)']) {
        assert.equal((await call(who, 'GET', `/api/db/counterparties?${query}`)).statusCode, 403, `${who}: ${query}`)
      }
      assert.equal((await call(who, 'PATCH', '/api/db/counterparties?id=eq.x', { body: { ogrn: '1' } })).statusCode, 403, `${who}: запись`)
    }
    assert.equal(seen.length, 0)
  })

  it('«*» (с select и без), вложенный «*» и ответ записи — явный перечень: роли и режимы получают одно и то же', async () => {
    for (const mode of ['enforce', 'log']) {
      await makeApp({ readReference: mode })
      for (const who of ['admin', 'editor', null]) {
        seen.length = 0
        for (const url of ['/api/db/counterparties?select=*&order=name.asc&order=id.asc', '/api/db/counterparties?order=name.asc&order=id.asc']) {
          const res = await call(who, 'GET', url)
          assert.equal(res.statusCode, 200, `${who}/${mode}`)
        }
        for (const r of seen) assert.match(r.url, new RegExp(`^/counterparties\\?(select=${EXPLICIT}&order=name\\.asc&order=id\\.asc|order=name\\.asc&order=id\\.asc&select=${EXPLICIT})$`), `${who}/${mode}`)
      }
    }
    await makeApp()
    seen.length = 0
    const nested = await call('admin', 'GET', '/api/db/tenders?select=*,objects(name),winner:counterparties!winner_counterparty_id(*)&limit=1')
    assert.equal(nested.statusCode, 200)
    assert.equal(seen[0].url, `/tenders?select=*,objects(name),winner:counterparties!winner_counterparty_id(${EXPLICIT})&limit=1`)
    const spread = await call('admin', 'GET', '/api/db/tender_counterparties?select=id,...counterparties(*)')
    assert.equal(spread.statusCode, 200)
    assert.equal(seen[1].url, `/tender_counterparties?select=id,...counterparties(${EXPLICIT})`)
    // Сотрудник с ограничением по колонкам: «*» остаётся отказом прав раздела (проверяется исходный запрос), защита его не открывает.
    assert.equal((await call('guest', 'GET', '/api/db/counterparties?select=*')).statusCode, 403)
    assert.equal(seen.length, 2)
  })

  it('запись: ключ тела с защищённой колонкой — отказ; return=representation — проекция; обычная запись проходит как раньше', async () => {
    for (const who of ['admin', 'editor']) {
      for (const [method, url] of [['POST', '/api/db/counterparties'], ['PATCH', '/api/db/counterparties?id=eq.x'], ['POST', '/api/db/counterparties?on_conflict=inn']]) {
        for (const c of PROTECTED) {
          const one = await call(who, method, url, { body: { name: 'Вымышленный контрагент', [c]: 'x' } })
          assert.equal(one.statusCode, 403, `${who} ${method} ${c}`)
          assert.match(one.json().message, new RegExp(`counterparties \\(колонка ${c}\\)`))
          const many = await call(who, method, url, { body: [{ name: 'А' }, { name: 'Б' }, { name: 'В', [c]: null }] })
          assert.equal(many.statusCode, 403, `${who} ${method} ${c}: массив`)
        }
        const csv = await call(who, method, url, { body: 'name,ogrn\nX,1', headers: { 'content-type': 'text/csv' } })
        assert.equal(csv.statusCode, 403, `${who} ${method}: CSV`)
      }
    }
    assert.equal(seen.length, 0)
    const ok = await call('editor', 'POST', '/api/db/counterparties', { body: [{ name: 'Вымышленный контрагент', inn: '7700000000', vat_exempt: false }] })
    assert.equal(ok.statusCode, 200)
    assert.deepEqual([seen[0].method, seen[0].url], ['POST', '/counterparties'])
    assert.equal(JSON.parse(seen[0].body)[0].inn, '7700000000', 'тело — как есть')
    seen.length = 0
    const rep = await call('editor', 'PATCH', '/api/db/counterparties?id=eq.x', { body: { notes: 'п' }, headers: { prefer: 'return=representation' } })
    assert.equal(rep.statusCode, 200)
    assert.equal(seen[0].url, `/counterparties?id=eq.x&select=${EXPLICIT}`)
    const del = await call('admin', 'DELETE', '/api/db/counterparties?id=eq.x', { headers: { prefer: 'return=representation' } })
    assert.equal(del.statusCode, 200)
    assert.equal(seen[1].url, `/counterparties?id=eq.x&select=${EXPLICIT}`)
    const min = await call('admin', 'PATCH', '/api/db/counterparties?id=eq.x', { body: { notes: 'п' } })
    assert.equal(min.statusCode, 200)
    assert.equal(seen[2].url, '/counterparties?id=eq.x', 'без представления адрес не меняется')
    // PUT шлюз не принимает вовсе (только GET, HEAD, POST, PATCH, DELETE): через него тело с защищённым ключом тоже не пройти.
    const put = await call('admin', 'PUT', '/api/db/counterparties?id=eq.x', { body: { ogrn: '1' } })
    assert.ok([404, 405].includes(put.statusCode), `PUT: ${put.statusCode}`)
    assert.equal(seen.length, 3, 'PUT до PostgREST не дошёл')
    // Условие по защищённой колонке у обновления и удаления — отказ (иначе это оракул значений).
    for (const [method, url] of [['PATCH', '/api/db/counterparties?ogrn=eq.1'], ['DELETE', '/api/db/counterparties?full_name=ilike.*a*']]) {
      assert.equal((await call('admin', method, url, ...(method === 'PATCH' ? [{ body: { notes: 'x' } }] : []))).statusCode, 403, url)
    }
    // Запись в другую таблицу с вложенным counterparties(*) — перепис, с защищённой колонкой — отказ.
    seen.length = 0
    const other = await call('admin', 'POST', '/api/db/tenders', { body: { work_description: 'вымышленная работа' }, headers: { prefer: 'return=representation' } })
    assert.equal(other.statusCode, 200)
    assert.equal(seen[0].url, '/tenders', 'без select у другой таблицы адрес не трогаем')
    const withEmbed = await call('admin', 'POST', '/api/db/tenders?select=*,counterparties(*)', { body: { work_description: 'вымышленная работа' }, headers: { prefer: 'return=representation' } })
    assert.equal(withEmbed.statusCode, 200)
    assert.equal(seen[1].url, `/tenders?select=*,counterparties(${EXPLICIT})`)
    assert.equal((await call('admin', 'POST', '/api/db/tenders?select=*,counterparties(ogrn)', { body: {}, headers: { prefer: 'return=representation' } })).statusCode, 403)
    // Тело другой таблицы с ключом ogrn / full_name — не защищённая колонка.
    assert.equal((await call('admin', 'POST', '/api/db/tenders', { body: { ogrn: 'x', full_name: 'y' } })).statusCode, 200)
  })

  it('подрядчик, которому открыли counterparties, — те же отказы до его списка; запрос без защищённых колонок идёт дальше по его списку', async () => {
    for (const query of ['select=ogrn', 'select=id,full_name', 'select=id&focus_data->x=eq.1', 'select=id&order=ogrn']) {
      assert.equal((await call('contractor', 'GET', `/api/db/counterparties?${query}`)).statusCode, 403, query)
    }
    assert.equal((await call('contractor', 'PATCH', '/api/db/counterparties?id=eq.x', { body: { focus_data: {} } })).statusCode, 403)
    assert.equal(seen.length, 0)
    // Без защищённых колонок решает его список; форма запроса недоверенного профиля действует как прежде.
    assert.equal((await call('contractor', 'GET', '/api/db/counterparties?select=id,name')).statusCode, 200)
    assert.equal((await call('contractor', 'GET', '/api/db/counterparties?select=id&or=(name.eq.a,id.eq.b)')).statusCode, 400)
    seen.length = 0
    const star = await call('contractor', 'GET', '/api/db/counterparties?select=*')
    assert.equal(star.statusCode, 200)
    assert.equal(seen[0].url, `/counterparties?select=${EXPLICIT}`, 'у подрядчика «*» тоже раскрывается в перечень')
  })

  it('анонимный запрос: тот же отказ (401) и тот же перепис «*»', async () => {
    assert.equal((await call(null, 'GET', '/api/db/counterparties?select=ogrn')).statusCode, 401)
    assert.equal((await call(null, 'GET', '/api/db/tenders?select=id,counterparties(full_name)')).statusCode, 401)
    assert.equal(seen.length, 0)
    const star = await call(null, 'GET', '/api/db/counterparties?select=*&limit=3')
    assert.equal(star.statusCode, 200)
    assert.equal(seen[0].url, `/counterparties?select=${EXPLICIT}&limit=3`)
  })

  it('самопроверка шлюза: без списка (пустой protectedColumns) известный плохой запрос доходит до PostgREST', async () => {
    await makeApp({ protectedColumns: guard.validateProtectedColumns({ tables: {} }) })
    const res = await call('admin', 'GET', '/api/db/counterparties?select=id,ogrn,full_name,focus_data&focus_data->x=eq.1')
    assert.equal(res.statusCode, 200)
    assert.equal(seen.length, 1, 'с пустым списком запрос ушёл в базу: на настоящем списке он отказан выше')
    assert.equal(decodeURIComponent(seen[0].url), '/counterparties?select=id,ogrn,full_name,focus_data&focus_data->x=eq.1')
    assert.equal((await call('admin', 'PATCH', '/api/db/counterparties?id=eq.x', { body: { ogrn: '1' } })).statusCode, 200)
    await makeApp()
    seen.length = 0
    assert.equal((await call('admin', 'GET', '/api/db/counterparties?select=id,ogrn,full_name,focus_data&focus_data->x=eq.1')).statusCode, 403)
    assert.equal((await call('admin', 'PATCH', '/api/db/counterparties?id=eq.x', { body: { ogrn: '1' } })).statusCode, 403)
    assert.equal(seen.length, 0)
  })

  it('отказ записывается в журнал без значений и без почты', async () => {
    await call('editor', 'GET', '/api/db/counterparties?select=ogrn&inn=eq.7700000000')
    const text = JSON.stringify(logs)
    assert.match(text, /db protected column denied/)
    assert.doesNotMatch(text, /7700000000|@/)
  })
})

// Шлюз целиком, как собирает его сервер: настоящие списки allow.json / allow-contractor.json / карта db-sections.json и свой токен входа Supabase.
describe('защищённые колонки: сервер в сборе (настоящие списки и карта разделов)', { skip }, () => {
  let buildApp
  let upstream
  let seen
  let app
  let modes
  const U = {
    admin: '11111111-1111-4111-8111-111111111111',
    viewer: '22222222-2222-4222-8222-222222222222',
    contractor: '77777777-7777-4777-8777-777777777777',
  }
  const ROWS = {
    [U.admin]: { role: 'admin', is_approved: true, perms: {} },
    [U.viewer]: { role: 'viewer', is_approved: true, perms: { counterparties: [true, false] } },
    [U.contractor]: { role: 'contractor', counterparty_id: 'c0000000-0000-4000-8000-000000000001', is_approved: true, perms: {} },
  }
  const call = (method, url, { who, body } = {}) => app.inject({
    method, url, payload: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(who ? { authorization: `Bearer ${userToken(SUPABASE_URL, who)}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  })
  async function makeApp() {
    await app?.close()
    const { rightsFromRow } = await lib('sectionRights.js')
    app = buildApp({
      logger: { level: 'silent' },
      config: {
        host: '127.0.0.1', port: 0, supabaseUrl: SUPABASE_URL, supabaseAnonKey: projectKey('anon'), supabaseServiceKey: projectKey('service_role'),
        supabaseJwtSecret: SECRET, anthropicApiKey: '', ratesApiKeys: [], required: ['supabase'], s3: {},
        dbGateway: { upstream: upstream.url, secret: GATEWAY_SECRET, dbRole: 'portal_owner' },
        security: { dbSectionsWrite: modes.write, dbSectionsReadReference: modes.readReference, apiKeysSource: 'env', uploadMaxBytes: 104857600, uploadMaxBytesRd: 314572800 },
      },
      deps: { sectionRights: { get: async (id) => rightsFromRow(ROWS[id] || null) } },
    })
    await app.ready()
  }
  before(async () => {
    ;({ buildApp } = await import(path.join(SERVER, 'src', 'app.js')))
    seen = []
    const server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString('utf8') })
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end('[]')
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    upstream = { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) }
  })
  after(async () => {
    await app?.close()
    await upstream?.close()
  })
  beforeEach(async () => {
    seen.length = 0
    modes = { write: 'enforce', readReference: 'enforce' }
    await makeApp()
  })

  for (const readReference of ['enforce', 'log']) {
    it(`сотрудник с правом на контрагентов и администратор, справочное чтение «${readReference}»: защищённое закрыто, «*» раскрыт, обычное идёт как раньше`, async () => {
      modes = { write: 'enforce', readReference }
      await makeApp()
      for (const who of [U.viewer, U.admin]) {
        seen.length = 0
        for (const query of ['select=id,ogrn', 'select=full_name', 'select=*&focus_data->checks->>x=eq.1', 'select=id&order=focus_imported_at.desc',
          'select=id&or=(name.eq.a,focus_report_date.is.null)']) {
          assert.equal((await call('GET', `/api/db/counterparties?${query}`, { who })).statusCode, 403, query)
        }
        assert.equal((await call('GET', '/api/db/tender_counterparties?select=id,counterparties(ogrn)', { who })).statusCode, 403)
        assert.equal(seen.length, 0)
        // Запрос страницы реестра: «*» и контакты (у контактов full_name — их колонка, не защищённая).
        const page = await call('GET', '/api/db/counterparties?select=*,counterparty_contacts%20(id,%20full_name,%20position,%20phone,%20email)&order=name.asc&order=id.asc&limit=1000&offset=0', { who })
        assert.equal(page.statusCode, 200)
        const sent = new URL(`http://upstream${seen[0].url}`)
        assert.equal(sent.searchParams.get('select'), `${EXPLICIT},counterparty_contacts(id,full_name,position,phone,email)`)
        assert.deepEqual([...sent.searchParams.keys()], ['select', 'order', 'order', 'limit', 'offset'])
        assert.deepEqual(sent.searchParams.getAll('order'), ['name.asc', 'id.asc'])
        const plain = await call('GET', '/api/db/counterparties?select=id,name,inn&order=name.asc', { who })
        assert.equal(plain.statusCode, 200)
        assert.equal(seen[1].url, '/counterparties?select=id,name,inn&order=name.asc')
      }
    })
  }

  it('запись: администратор и сотрудник с правом на правку — ключ защищённой колонки отказан (в том числе по праву администратора)', async () => {
    ROWS[U.viewer] = { role: 'lawyer', is_approved: true, perms: { counterparties: [true, true] } }
    try {
      for (const who of [U.viewer, U.admin]) {
        assert.equal((await call('PATCH', '/api/db/counterparties?id=eq.x', { who, body: { ogrn: '7700000000001' } })).statusCode, 403)
        assert.equal((await call('POST', '/api/db/counterparties', { who, body: [{ name: 'А' }, { name: 'Б', focus_data: {} }] })).statusCode, 403)
      }
      assert.equal(seen.length, 0)
      assert.equal((await call('PATCH', '/api/db/counterparties?id=eq.x', { who: U.viewer, body: { notes: 'п' } })).statusCode, 200)
    } finally {
      ROWS[U.viewer] = { role: 'viewer', is_approved: true, perms: { counterparties: [true, false] } }
    }
  })

  it('подрядчик и аноним: counterparties им не открыты — любой запрос, в том числе с защищённой колонкой, отказан до PostgREST', async () => {
    for (const query of ['select=*', 'select=ogrn', 'select=id&full_name=eq.x']) {
      const res = await call('GET', `/api/db/counterparties?${query}`, { who: U.contractor })
      assert.ok([401, 403, 404].includes(res.statusCode) && res.statusCode !== 200, `подрядчик: ${query} → ${res.statusCode}`)
      assert.equal((await call('GET', `/api/db/counterparties?${query}`)).statusCode, 401, `аноним: ${query}`)
    }
    assert.equal(seen.length, 0)
  })
})

describe('защищённые колонки: другие пути данных', { skip }, () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? (e.name === 'shared' || e.name === 'node_modules' ? [] : walk(p)) : (p.endsWith('.js') ? [p] : [])
  })

  // Серверный SQL, читающий контрагентов, называет колонки. Строка целиком (c.*, to_jsonb(c), select * from counterparties) отдала бы
  // и защищённые колонки клиенту. Единственное исключение — cp.* над CTE с явными колонками (orgAdmin.js).
  it('серверные запросы к counterparties не берут строку целиком (кроме CTE с явными колонками)', () => {
    const found = []
    const patterns = [
      /\b(?:c|cp|counterparties)\.\*/g,
      /select\s+\*\s+from\s+(?:public\.)?counterparties\b/gi,
      /\b(?:to_jsonb|to_json|row_to_json|jsonb_agg|json_agg)\(\s*(?:c|cp|counterparties)\s*\)(?!\s*(?:->|#>))/gi,
      /\bfrom\s+(?:public\.)?counterparties\s+\w*\s*[^;`]*\breturning\s+\*/gi,
    ]
    for (const file of walk(path.join(SERVER, 'src'))) {
      const text = fs.readFileSync(file, 'utf8')
      if (!/\bcounterparties\b/.test(text)) continue
      for (const re of patterns) for (const m of text.matchAll(re)) found.push(`${path.relative(SERVER, file)}: ${m[0].replace(/\s+/g, ' ')}`)
    }
    assert.deepEqual(found, ['src/lib/auth/orgAdmin.js: cp.*'])
    const orgAdmin = fs.readFileSync(path.join(SERVER, 'src', 'lib', 'auth', 'orgAdmin.js'), 'utf8')
    assert.match(orgAdmin, /with cp as \(\s*select c\.id, c\.name, c\.inn, c\.status::text as status, \(to_jsonb\(c\) ->> 'counterparty_number'\)::int as number\s+from public\.counterparties c/, 'cp — CTE с явными колонками')
  })

  it('функции и представления из allow.json не возвращают строки counterparties', () => {
    const allow = readData('allow.json')
    const sqlFiles = [path.join(ROOT, 'migration', 'schema', 'prod-schema.sql'),
      ...fs.readdirSync(path.join(ROOT, 'migration', 'yandex')).filter((f) => f.endsWith('.sql') && !f.endsWith('.check.sql')).sort().map((f) => path.join(ROOT, 'migration', 'yandex', f))]
    const returns = new Map()
    const views = new Map()
    for (const file of sqlFiles) {
      const sql = fs.readFileSync(file, 'utf8')
      for (const m of sql.matchAll(/CREATE (?:OR REPLACE )?FUNCTION\s+(?:public\.)?([a-z_][a-z0-9_]*)\s*\(([\s\S]*?)\)\s*RETURNS\s+([^\n]*(?:\n\s+\([^\n]*)?)/gi)) returns.set(m[1], m[3])
      for (const m of sql.matchAll(/CREATE (?:OR REPLACE )?VIEW\s+(?:public\.)?([a-z_][a-z0-9_]*)\s+(?:WITH\s*\([^)]*\)\s*)?AS\s+([\s\S]*?);\n/gi)) views.set(m[1], m[2])
    }
    for (const fn of Object.keys(allow.rpc)) {
      if (!returns.has(fn)) continue // osp_can, osp_is_employee и др. — встроенные в слепок прода, строк таблиц не возвращают
      assert.doesNotMatch(returns.get(fn), /\b(?:SETOF\s+)?(?:public\.)?counterparties\b(?!_)/i, `${fn} возвращает строки counterparties`)
    }
    for (const name of Object.keys(allow.tables).filter((t) => views.has(t))) {
      const body = views.get(name)
      assert.doesNotMatch(body, /\b(?:c|cp|counterparties)\.\*/, `${name}: представление отдаёт строку counterparties целиком`)
      assert.doesNotMatch(body, /\b(?:c|cp)\.(?:focus_data|focus_report_date|focus_imported_at|ogrn|full_name)\b/, `${name}`)
    }
  })

  it('опрос таблиц клиентом читает counterparties через тот же шлюз: «*» → перечень, отметка времени — updated_at', async () => {
    const polling = fs.readFileSync(path.join(ROOT, 'src', 'api', 'tablePolling.js'), 'utf8')
    assert.match(polling, /\.select\(columns\)/, 'чтение таблицы целиком — через db-клиент и шлюз, а не прямым путём')
    const { guardQuery, loadProtectedColumns } = await lib('dbProtectedColumns.js')
    const cfg = loadProtectedColumns()
    const params = 'select=*&order=id.asc'
    assert.equal(guardQuery(cfg, { kind: 'table', name: 'counterparties', method: 'GET', rawQuery: params }).rawQuery, `select=${EXPLICIT}&order=id.asc`)
    assert.equal(guardQuery(cfg, { kind: 'table', name: 'counterparties', method: 'GET', rawQuery: 'select=id,updated_at&updated_at=gt.2026-12-01T00:00:00Z&order=updated_at.asc,id.asc' }).rawQuery,
      'select=id,updated_at&updated_at=gt.2026-12-01T00:00:00Z&order=updated_at.asc,id.asc')
  })
})
