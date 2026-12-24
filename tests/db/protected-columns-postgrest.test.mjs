// Защищённые колонки контрагентов на настоящем PostgREST (дифференциальная проверка, этап 2 «Контур.Фокус», шаг A2).
//
// Проверка запросов в server/osp-api/src/lib/dbProtectedColumns.js написана по правилам разбора PostgREST, а их легко прочитать неверно:
// путь связи в условии PostgREST читает по имени или псевдониму, без пробелов и кавычек, вложение — по имени колонки-ключа. Поэтому здесь
// каждый известный плохой запрос идёт на тот же PostgREST, что работает на сервере (образ из deploy/docker/postgrest.image), и должен
//   • либо быть отказан проверкой колонок (запрос в PostgREST не уходит),
//   • либо отклонён самим PostgREST (ответ 4xx).
// Ответ 200 с отфильтрованными или упорядоченными по защищённой колонке строками, а равно с самой колонкой — провал.
// Хорошие запросы интерфейса (select-строки с counterparties из src/, опрос таблиц, ответ записи) проходят и не ломаются, «*» раскрыт в перечень.
// Стенд — урезанная схема (counterparties с шестью защищёнными колонками (пять колонок отчёта и focus_details), tenders с winner_counterparty_id, связь «многие ко многим»
// projects ↔ counterparties) на PostgreSQL 17; данные вымышленные. Контейнеры (база, PostgREST) удаляются в after.
// Нужен Docker и образ PostgREST: без них набор пропущен (пропуск — не прохождение). Запускать под flock общих тяжёлых прогонов.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { ROOT, skipReason, startEmpty, psqlAt } from './lib/stand.mjs'
import {
  PROTECTED, BAD_ROOT, BAD_EMBED, BAD_MANY, BAD_KEY, BAD_UNRESOLVED, BAD_WIRE, BAD_FUNCTIONS, ROW_FUNCTIONS, GOOD, everyBad, leaks, fill, pathMatrix,
  SPELLINGS,
} from '../osp-api/lib/protected-columns-cases.mjs'

const SERVER = path.join(ROOT, 'server', 'osp-api')
const dockerImageLine = fs.readFileSync(path.join(ROOT, 'deploy', 'docker', 'postgrest.image'), 'utf8').split('\n').find((l) => l.trim() && !l.startsWith('#'))
// Версия — та же, что на сервере; образ берётся по тегу (digest из postgrest.image сверяет tests/deploy/images.test.mjs).
const PGRST_IMAGE = dockerImageLine.trim().replace(/@.*$/, '')
const hasImage = () => spawnSync('docker', ['image', 'inspect', PGRST_IMAGE], { stdio: 'ignore' }).status === 0
const hasServerDeps = fs.existsSync(path.join(SERVER, 'node_modules', 'jose')) && fs.existsSync(path.join(SERVER, 'node_modules', 'fastify'))
const reason = skipReason() || (!hasImage() && `нет образа ${PGRST_IMAGE} (docker pull)`) || (!hasServerDeps && 'нет зависимостей: npm ci --prefix server/osp-api')

const JWT_SECRET = 'internal-gateway-secret-0123456789-abcdefghij'
const CP1 = 'c0000000-0000-4000-8000-000000000001'
const CP2 = 'c0000000-0000-4000-8000-000000000002'

const SCHEMA = `
create table counterparties (
  id uuid primary key default gen_random_uuid(),
  name text not null, inn text, kpp text, legal_address text, actual_address text,
  created_at timestamptz default now(), updated_at timestamptz default now(),
  website text, work_type text, status text default 'active', notes text, department text, deleted_at timestamptz,
  vat_rate numeric(5,2), vat_exempt boolean not null default false, registered_via text, registered_at timestamptz,
  counterparty_number integer generated always as identity,
  focus_data jsonb, focus_report_date date, focus_imported_at timestamptz, ogrn text, full_name text, focus_details jsonb
);
create table counterparty_contacts (
  id uuid primary key default gen_random_uuid(),
  counterparty_id uuid not null references counterparties(id) on delete cascade,
  full_name text, position text, phone text, email text, created_at timestamptz default now()
);
create table objects (id uuid primary key default gen_random_uuid(), name text, status text, address text, map_link text);
create table contacts (id uuid primary key default gen_random_uuid(), full_name text, position text, phone text);
create table tenders (
  id uuid primary key default gen_random_uuid(),
  work_description text, object_id uuid references objects(id),
  winner_counterparty_id uuid references counterparties(id),
  responsible_contact_id uuid references contacts(id)
);
create table tender_counterparties (
  id uuid primary key default gen_random_uuid(),
  tender_id uuid not null references tenders(id) on delete cascade,
  counterparty_id uuid not null references counterparties(id) on delete cascade,
  status text
);
create table tender_winners (
  id uuid primary key default gen_random_uuid(),
  tender_id uuid not null references tenders(id) on delete cascade,
  counterparty_id uuid not null references counterparties(id) on delete cascade,
  scope_note text
);
create table projects (id uuid primary key default gen_random_uuid(), title text);
create table project_counterparties (
  project_id uuid not null references projects(id) on delete cascade,
  counterparty_id uuid not null references counterparties(id) on delete cascade,
  primary key (project_id, counterparty_id)
);
create table contracts (
  id uuid primary key default gen_random_uuid(), contract_number text, object_id uuid references objects(id),
  counterparty_id uuid references counterparties(id)
);
create table contract_counterparties (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null references contracts(id) on delete cascade,
  counterparty_id uuid not null references counterparties(id) on delete cascade,
  sort_order integer default 0
);
create table user_roles (id uuid primary key default gen_random_uuid(), full_name text, role text);
-- Вычисляемая связь (функция от строки, отдающая контрагентов): в миграциях таких нет; имя не таблица шлюза — проверка обязана отказать.
create function peek(tenders) returns setof counterparties language sql stable as 'select * from counterparties';

insert into counterparties (id, name, inn, ogrn, full_name, focus_data, focus_details, status) values
  ('${CP1}', 'Вымышленный подрядчик А', '7700000001', '1111', 'ООО «Полное имя А»', '{"company":{"status":"active"}}', '{"version":1,"reportDate":"2026-12-01","contacts":{"phones":["+70000000001"]}}', 'active'),
  ('${CP2}', 'Вымышленный подрядчик Б', '7700000002', '2222', 'ООО «Полное имя Б»', '{"company":{"status":"liquidated"}}', '{"version":1,"reportDate":"2026-12-02","contacts":{"phones":["+70000000002"]}}', 'active');
insert into counterparty_contacts (counterparty_id, full_name, position) values ('${CP1}', 'Вымышленный Контакт', 'директор');
insert into objects (id, name, status) values ('b0000000-0000-4000-8000-000000000001', 'Вымышленный объект', 'main_construction');
insert into contacts (id, full_name) values ('d0000000-0000-4000-8000-000000000001', 'Вымышленный ответственный');
insert into tenders (id, work_description, object_id, winner_counterparty_id, responsible_contact_id) values
  ('a0000000-0000-4000-8000-000000000001', 'Вымышленная работа 1', 'b0000000-0000-4000-8000-000000000001', '${CP1}', 'd0000000-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-000000000002', 'Вымышленная работа 2', 'b0000000-0000-4000-8000-000000000001', '${CP2}', null);
insert into tender_counterparties (tender_id, counterparty_id, status) values
  ('a0000000-0000-4000-8000-000000000001', '${CP1}', 'proposal_provided'), ('a0000000-0000-4000-8000-000000000002', '${CP2}', 'invited');
insert into tender_winners (tender_id, counterparty_id, scope_note) values ('a0000000-0000-4000-8000-000000000001', '${CP1}', 'вся работа');
insert into projects (id, title) values ('e0000000-0000-4000-8000-000000000001', 'Вымышленный проект');
insert into project_counterparties values ('e0000000-0000-4000-8000-000000000001', '${CP1}'), ('e0000000-0000-4000-8000-000000000001', '${CP2}');
insert into contracts (id, contract_number, object_id, counterparty_id) values ('f0000000-0000-4000-8000-000000000001', 'Д-1', 'b0000000-0000-4000-8000-000000000001', '${CP1}');
insert into contract_counterparties (contract_id, counterparty_id) values ('f0000000-0000-4000-8000-000000000001', '${CP1}');
insert into user_roles (full_name, role) values ('Вымышленный пользователь', 'viewer');
`
const TABLES = ['counterparties', 'counterparty_contacts', 'objects', 'contacts', 'tenders', 'tender_counterparties', 'tender_winners', 'projects',
  'project_counterparties', 'contracts', 'contract_counterparties', 'user_roles']

describe('защищённые колонки на настоящем PostgREST: плохой запрос отказан проверкой или отклонён PostgREST', { skip: reason, timeout: 600000 }, () => {
  let db
  let container
  let url
  let g
  let cfg
  let columns
  let relations
  let gateway
  let dbGateway

  const rawGet = async (table, rawQuery, init = {}) => {
    const res = await fetch(`${url}/${table}${rawQuery ? `?${rawQuery}` : ''}`, init)
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* не JSON */ }
    return { status: res.status, text, json }
  }
  // Запрос так, как он дошёл бы до PostgREST через шлюз: разбор адреса и проверка колонок решают, уходит ли он и в каком виде.
  const guarded = async (table, rawQuery, { method = 'GET', prefer = '', body, headers = {} } = {}) => {
    const unreadable = dbGateway.addressProblem(rawQuery)
    if (unreadable) return { closed: true, by: 'guard', why: unreadable }
    const r = g.guardQuery(cfg, { kind: 'table', name: table, method, rawQuery, prefer, relations })
    if (r.denied || r.error) return { closed: true, by: 'guard', why: r.denied || r.error }
    const hidden = dbGateway.logicColumnProblem(cfg, { kind: 'table', name: table, params: new URLSearchParams(rawQuery) })
    if (hidden) return { closed: true, by: 'guard', why: hidden }
    const res = await rawGet(table, r.rawQuery, { method, headers: { ...(prefer ? { prefer } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body })
    return { closed: false, sent: r.rawQuery, ...res }
  }

  before(async () => {
    g = await import(path.join(SERVER, 'src', 'lib', 'dbProtectedColumns.js'))
    dbGateway = await import(path.join(SERVER, 'src', 'routes', 'dbGateway.js'))
    cfg = g.loadProtectedColumns()
    columns = JSON.parse(fs.readFileSync(path.join(SERVER, 'src', 'data', 'db-protected-columns.json'), 'utf8')).tables.counterparties.columns
    relations = new Set(TABLES)
    db = startEmpty()
    try {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-pc-'))
      fs.writeFileSync(path.join(tmp, 'schema.sql'), SCHEMA)
      psqlAt(db.port, null, { file: path.join(tmp, 'schema.sql') })
      fs.rmSync(tmp, { recursive: true, force: true })
      const port = 31000 + Math.floor(Math.random() * 1000) // ниже портов исходящих соединений (32768–60999)
      container = `osp-test-pgrst-pc-${process.pid}-${port}`
      const run = spawnSync('docker', ['run', '-d', '--rm', '--name', container, '--network', 'host',
        '-e', `PGRST_DB_URI=postgres://postgres@127.0.0.1:${db.port}/postgres`, '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=postgres',
        '-e', `PGRST_JWT_SECRET=${JWT_SECRET}`, '-e', `PGRST_SERVER_PORT=${port}`, '-e', 'PGRST_DB_MAX_ROWS=1000', PGRST_IMAGE], { encoding: 'utf8' })
      assert.equal(run.status, 0, run.stderr)
      url = `http://127.0.0.1:${port}`
      const deadline = Date.now() + 120000
      for (;;) {
        const status = await fetch(`${url}/counterparties?select=id&limit=1`).then((r) => r.status, () => 0)
        if (status === 200) break
        if (Date.now() > deadline) throw new Error(`PostgREST не поднялся (последний ответ ${status})`)
        await new Promise((r) => setTimeout(r, 300))
      }
    } catch (e) {
      if (container) spawnSync('docker', ['rm', '-fv', container], { stdio: 'ignore' })
      db.stop()
      throw e
    }
  })
  after(async () => {
    await gateway?.close()
    if (container) spawnSync('docker', ['rm', '-fv', container], { stdio: 'ignore' })
    db?.stop()
  })

  // Без этого весь набор ничего не доказывает: если стенд не выдаёт утечку на заведомо плохом запросе, «PostgREST отклонил» — пустые слова.
  it('контроль стенда: без проверки колонок заведомо плохие запросы возвращают данные — фильтр, порядок и сами колонки', async () => {
    const all = await rawGet('tenders', 'select=id,winner:counterparties!winner_counterparty_id!inner(id)')
    assert.equal(all.json.length, 2)
    // Шесть форм судейства: фильтр по ogrn пути связи даёт ровно одну строку — оракул перебором.
    for (const query of [
      'select=id,winner:counterparties!winner_counterparty_id!inner(id)&counterparties.ogrn=eq.1111',
      'select=id,counterparties!winner_counterparty_id!inner(id)&%22counterparties%22.ogrn=eq.1111',
      'select=id,counterparties!winner_counterparty_id!inner(id)&counterparties%20.ogrn=eq.1111',
      'select=id,counterparties!winner_counterparty_id!inner(id)&%20counterparties.ogrn=eq.1111',
      'select=id,winner:counterparties!winner_counterparty_id!inner(id)&counterparties.or=(ogrn.eq.1111)',
      'select=id,winner:counterparties!winner_counterparty_id!inner(id)&counterparties%20.or=(ogrn.eq.1111)',
    ]) {
      const res = await rawGet('tenders', query)
      assert.equal(res.status, 200, query)
      assert.equal(res.json.length, 1, `${query}: фильтр по защищённой колонке сработал`)
    }
    const key = await rawGet('tenders', 'select=id,winner_counterparty_id(id,ogrn)')
    assert.equal(key.status, 200)
    assert.deepEqual(key.json.map((r) => r.winner_counterparty_id.ogrn).sort(), ['1111', '2222'], 'вложение по колонке-ключу отдаёт ogrn')
    const order = await rawGet('projects', 'select=id,counterparties(id)&counterparties.order=ogrn.desc')
    assert.deepEqual(order.json[0].counterparties.map((c) => c.id), [CP2, CP1], 'порядок по защищённой колонке «многие ко многим»')
    const star = await rawGet('counterparties', 'select=*&limit=1')
    assert.ok(leaks(star.json).length >= 4, `«*» без проверки отдаёт защищённые колонки: ${leaks(star.json)}`)
  })

  it('контроль стенда: «#», «\\», or / and, байт NUL и функция от строки без проверок действительно доходят до защищённых колонок', async () => {
    const orValue = (value) => `counterparties?select=id&or=${encodeURIComponent(value)}`
    const ids = async (address) => {
      const res = await rawGet(address.split('?')[0], address.slice(address.indexOf('?') + 1))
      assert.equal(res.status, 200, `${address} → ${res.text.slice(0, 160)}`)
      return res.json.map((r) => r.id)
    }
    // «#»: fetch, как и построитель адреса шлюза, отрезает всё дальше — «select=id» не доходит.
    const cut = await rawGet('counterparties', 'order=name#&select=id')
    assert.equal(cut.status, 200)
    assert.ok(leaks(cut.json).length >= 4, `«#» отдаёт все колонки: ${leaks(cut.json)}`)
    assert.deepEqual(await ids('counterparties?select=id&order=%22og%5Crn%22.desc'), [CP2, CP1])
    assert.deepEqual(await ids('counterparties?select=id&%22focus%5C_data%22->company->>status=eq.liquidated'), [CP2])
    assert.deepEqual(await ids(orValue('(name.eq.a",ogrn.eq.1111,name.eq.b")')), [CP1])
    assert.deepEqual(await ids(orValue('(name.eq.a","ogrn\u0000".eq.1111,name.eq.b")')), [CP1])
    assert.deepEqual(await ids('counterparties?select=id&ogrn%00=eq.1111'), [CP1])
    assert.deepEqual(await ids('counterparties?select=id&%22ogrn%00zz%22=like.1*'), [CP1])
    const nul = await rawGet('counterparties', `id=eq.${CP1}&select=id,%22ogrn%00%22`)
    assert.equal(nul.json[0].ogrn, '1111', 'NUL в имени колонки select')
    // Функция от строки: всё содержимое строки, включая ogrn (у record_send — байтами).
    for (const f of ROW_FUNCTIONS.filter((x) => !['hash_record', 'pg_column_size'].includes(x))) {
      const res = await rawGet('counterparties', `id=eq.${CP1}&select=id,${f}`)
      assert.equal(res.status, 200, `${f} → ${res.text.slice(0, 160)}`)
      assert.match(res.text, f === 'record_send' ? /31313131/ : /1111/, `${f} отдаёт ogrn`)
    }
    // Неразобранный первый элемент select: PostgREST берёт пустой список и отдаёт все колонки.
    for (const select of [',id', '.,id', '(,id', '-id', '...id', '%0Aid', '%C2%A0id', '*%3A%3Atext']) {
      const res = await rawGet('counterparties', `id=eq.${CP1}&select=${select}`)
      assert.equal(res.status, 200, `${select} → ${res.text.slice(0, 160)}`)
      assert.ok(leaks(res.json).length >= 4, `select=${select} отдаёт все колонки: ${res.text.slice(0, 200)}`)
    }
    // Остаток после разобранного отбрасывается: условие на id пропало, строк две вместо одной.
    assert.equal((await ids(`counterparties?select=id&and=(status.eq.active),id.eq.${CP1}`)).length, 2)
    assert.deepEqual(await ids(`counterparties?select=id&id)zz=eq.${CP1}`), [CP1], 'от ключа фильтра остаётся разобранное начало')
    assert.equal((await ids(`counterparties?select=id&id.eq.${CP1}`)).length, 2, 'параметр без «=» PostgREST выбрасывает')
    assert.equal((await ids(`counterparties?select=id&id=not.in.(${CP1})x,${CP2})`)).length, 1)
    const computed = await rawGet('tenders', 'select=id,peek(id,ogrn)')
    assert.equal(computed.status, 200, computed.text)
    assert.match(computed.text, /1111/, 'вычисляемая связь отдаёт ogrn')
    // Тело записи с NUL в имени колонки PostgREST этой версии отклоняет сам (шлюз отказывает раньше).
    const write = await rawGet('counterparties', `id=eq.${CP1}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"ogrn\\u0000":"9"}' })
    assert.equal(write.status, 400, write.text)
  })

  it('формы адреса и функции от строки: проверки шлюза отказывают каждую', async (t) => {
    const all = [...BAD_WIRE, ...BAD_FUNCTIONS, ['tenders', 'select=id,peek(id,ogrn)']]
    const failed = []
    let wouldRun = 0
    for (const [table, query] of all) {
      if ((await rawGet(table, query)).status < 300) wouldRun += 1
      const r = await guarded(table, query)
      if (!r.closed) failed.push(`${table}?${query} → проверки пропустили, PostgREST ${r.status}: ${r.text.slice(0, 120)}`)
    }
    t.diagnostic(`форм ${all.length}: без проверок PostgREST выполнил бы ${wouldRun}`)
    assert.deepEqual(failed, [], `пропущено ${failed.length} из ${all.length}`)
    assert.ok(wouldRun >= 100, `без проверок выполнено ${wouldRun} — стенд должен видеть эти формы`)
  })

  it('плохие запросы: каждый либо отказан проверкой, либо отклонён PostgREST; 200 — провал', async (t) => {
    const groups = [
      ['counterparties', BAD_ROOT], ['tenders', BAD_EMBED], ['projects', BAD_MANY], ['tenders', BAD_KEY], ['tenders', BAD_UNRESOLVED],
    ]
    const stat = { guard: 0, postgrest: 0, wouldLeak: 0, total: 0 }
    const failed = []
    for (const [table, templates] of groups) {
      for (const [column, query] of everyBad(templates)) {
        stat.total += 1
        const r = await guarded(table, query)
        // Контрольный прогон без проверки: сколько из плохих запросов PostgREST выполнил бы (стенд видит утечки).
        const bare = await rawGet(table, query)
        if (bare.status < 300) stat.wouldLeak += 1
        if (r.closed) { stat.guard += 1; continue }
        if (r.status >= 400) { stat.postgrest += 1; continue }
        failed.push(`${table}?${query} (${column}) → проверка пропустила, PostgREST ${r.status}: ${r.text.slice(0, 120)}`)
      }
    }
    t.diagnostic(`плохих запросов ${stat.total}: отказано проверкой ${stat.guard}, отклонено PostgREST ${stat.postgrest}; без проверки PostgREST выполнил бы ${stat.wouldLeak}`)
    assert.deepEqual(failed, [], `пропущено ${failed.length} из ${stat.total}`)
    assert.ok(stat.total >= 400, `запросов: ${stat.total}`)
    assert.ok(stat.wouldLeak >= 150, `без проверки PostgREST выполнил бы ${stat.wouldLeak} запросов — стенд видит утечки`)
    assert.ok(stat.guard > stat.postgrest, `большую часть закрывает проверка, а не ошибка PostgREST: ${JSON.stringify(stat)}`)
  })

  // Проверка может закрывать все плохие запросы только потому, что знает именно эти написания: тогда PostgREST как «вторая сторона» ничего не находит
  // (раньше его ответов 4xx было 0 из 440). Здесь у каждого плохого шаблона есть двойник с РАЗРЕШЁННОЙ колонкой (name): если PostgREST выполняет его
  // и условие или порядок по связи сработали (ответ отличается от ответа без условия), то шаблон с каждой защищённой колонкой обязан быть отказан,
  // а сам двойник — пропущен (иначе проверка закрывает нужную форму «вслепую»).
  it('двойники плохих запросов с разрешённой колонкой: выполнил PostgREST и условие сработало — защищённый вариант отказан, двойник пропущен', async (t) => {
    const groups = [['counterparties', BAD_ROOT], ['tenders', BAD_EMBED], ['projects', BAD_MANY]]
    const stripConditions = (query) => query.split('&').filter((p) => p.startsWith('select=')).join('&')
    const stat = { templates: 0, executed: 0, effective: 0 }
    const failed = []
    const overblocked = []
    for (const [table, templates] of groups) {
      for (const template of templates) {
        stat.templates += 1
        const double = fill([template], 'name')[0]
        const res = await rawGet(table, double)
        if (res.status !== 200) continue
        stat.executed += 1
        const base = await rawGet(table, stripConditions(double))
        if (base.status !== 200 || JSON.stringify(res.json) === JSON.stringify(base.json)) continue
        stat.effective += 1
        for (const column of PROTECTED) {
          const protectedQuery = fill([template], column)[0]
          const r = g.guardQuery(cfg, { kind: 'table', name: table, method: 'GET', rawQuery: protectedQuery, relations })
          if (!(r.denied || r.error)) failed.push(`${table}?${protectedQuery}: условие по связи сработало на PostgREST, проверка пропустила`)
        }
        const pass = g.guardQuery(cfg, { kind: 'table', name: table, method: 'GET', rawQuery: double, relations })
        if (pass.denied || pass.error) overblocked.push(`${table}?${double} → ${pass.denied || pass.error}`)
      }
    }
    t.diagnostic(`шаблонов ${stat.templates}: двойник выполнен ${stat.executed}, условие сработало ${stat.effective}; двойник отказан проверкой: ${overblocked.length}`)
    assert.deepEqual(failed, [])
    assert.ok(stat.effective >= 15, `двойников с сработавшим условием: ${stat.effective} — без них сверка ничего не показывает`)
    assert.deepEqual(overblocked, [], 'проверка не отказывает допустимую колонку тем же написанием')
  })

  // Порождаемая матрица: написание сегмента пути (кавычки, пробелы, табуляция, перевод строки, неразрывный пробел, регистр, %2E, псевдоним или имя)
  // × где стоит (условие, or, and, order). Что из этого принимает PostgREST, не известно заранее — это и ищется.
  it('матрица написаний пути связи: что PostgREST принял и применил с разрешённой колонкой, то с защищённой отказано', async (t) => {
    const matrix = pathMatrix()
    const stat = { cases: matrix.length, executed: 0, effective: 0, spellings: new Set() }
    const failed = []
    const overblocked = []
    const baseCache = new Map()
    const rows = async (table, embedSelect) => {
      const key = `${table}|${embedSelect}`
      if (!baseCache.has(key)) baseCache.set(key, await rawGet(table, `select=id,${embedSelect}`))
      return baseCache.get(key)
    }
    for (const c of matrix) {
      const double = c.query('name')
      const res = await rawGet(c.table, double)
      if (res.status !== 200) continue
      stat.executed += 1
      let effective = false
      if (c.family === 'order') {
        const asc = await rawGet(c.table, c.ascending('name'))
        effective = asc.status === 200 && JSON.stringify(res.json) !== JSON.stringify(asc.json)
      } else {
        const base = await rows(c.table, c.embed)
        effective = base.status === 200 && Array.isArray(res.json) && res.json.length < base.json.length
      }
      if (!effective) continue
      stat.effective += 1
      stat.spellings.add(JSON.stringify(SPELLINGS('x')[Number(c.id.split('/')[2])]))
      for (const column of PROTECTED) {
        const query = c.query(column)
        const r = g.guardQuery(cfg, { kind: 'table', name: c.table, method: 'GET', rawQuery: query, relations })
        if (!(r.denied || r.error)) failed.push(`${c.id} ${column}: ${c.table}?${query}`)
      }
      const pass = g.guardQuery(cfg, { kind: 'table', name: c.table, method: 'GET', rawQuery: double, relations })
      if (pass.denied || pass.error) overblocked.push(`${c.id}: ${c.table}?${double} → ${pass.denied || pass.error}`)
    }
    t.diagnostic(`вариантов ${stat.cases}: PostgREST выполнил ${stat.executed}, условие сработало ${stat.effective} (написания: ${[...stat.spellings].join(' ')}); допустимая колонка отказана проверкой в ${overblocked.length}`)
    assert.deepEqual(failed, [], 'PostgREST применил написание пути, а проверка с защищённой колонкой его пропустила')
    assert.ok(stat.effective >= 40, `сработавших вариантов: ${stat.effective}`)
    assert.ok(stat.spellings.size >= 3, 'PostgREST принимает несколько написаний (простое, кавычки, пробелы)')
    assert.deepEqual(overblocked, [], 'допустимая колонка тем же написанием проходит')
  })

  it('хорошие запросы интерфейса: проходят на настоящем PostgREST, «*» раскрыт в перечень, защищённых колонок в ответе нет', async () => {
    for (const { table, query, rewrites } of GOOD) {
      const r = await guarded(table, query)
      assert.ok(!r.closed, `${table}?${query}: отказ проверки ${r.why}`)
      assert.ok(r.status >= 200 && r.status < 300, `${table}?${query} → ${r.status}: ${r.text.slice(0, 160)}`)
      assert.ok(Array.isArray(r.json) && r.json.length > 0, `${table}?${query}: пустой ответ — запрос ничего не проверил`)
      assert.deepEqual(leaks(r.json), [], `${table}?${query}`)
      if (rewrites) assert.notEqual(r.sent, query, 'адрес переписан')
      else assert.equal(r.sent, query, 'адрес не тронут')
      if (rewrites && table === 'counterparties') {
        for (const row of r.json) assert.deepEqual(Object.keys(row).filter((k) => k !== 'counterparty_contacts').sort(), [...columns].sort(), 'ровно перечень колонок')
      }
    }
    // Опрос таблиц клиентом: целиком (select=*), по отметке времени и по id.
    const all = await guarded('counterparties', 'select=*&order=id.asc&limit=1000&offset=0')
    assert.equal(all.json.length, 2)
    const ids = await guarded('counterparties', `select=*&id=in.(${CP1},${CP2})&order=id.asc`)
    assert.equal(ids.json.length, 2)
    assert.deepEqual(leaks(ids.json), [])
    const head = await guarded('counterparties', 'select=*', { method: 'HEAD', headers: { prefer: 'count=exact' } })
    assert.equal(head.status, 200)
  })

  it('ответ записи: POST, PATCH, DELETE с return=representation — только перечень колонок; с select=* из клиента — то же', async () => {
    const post = await guarded('counterparties', '', { method: 'POST', prefer: 'return=representation', body: JSON.stringify([{ name: 'Вымышленный новый', inn: '7700000099' }]) })
    assert.equal(post.status, 201, post.text)
    assert.deepEqual(Object.keys(post.json[0]).sort(), [...columns].sort())
    const id = post.json[0].id
    const star = await guarded('counterparties', 'select=*', { method: 'POST', prefer: 'return=representation', body: JSON.stringify({ name: 'Вымышленный второй' }) })
    assert.equal(star.status, 201, star.text)
    assert.deepEqual(Object.keys(star.json[0]).sort(), [...columns].sort())
    const patch = await guarded('counterparties', `id=eq.${id}`, { method: 'PATCH', prefer: 'return=representation', body: JSON.stringify({ notes: 'правка' }) })
    assert.equal(patch.status, 200, patch.text)
    assert.deepEqual(Object.keys(patch.json[0]).sort(), [...columns].sort())
    assert.equal(patch.json[0].notes, 'правка')
    assert.deepEqual(leaks(patch.json), [])
    const del = await guarded('counterparties', `id=eq.${id}`, { method: 'DELETE', prefer: 'return=representation' })
    assert.equal(del.status, 200, del.text)
    assert.deepEqual(Object.keys(del.json[0]).sort(), [...columns].sort())
    // Без представления адрес не меняется и ответа нет.
    const quiet = await guarded('counterparties', `id=eq.${CP2}`, { method: 'PATCH', prefer: 'return=minimal', body: JSON.stringify({ notes: 'тихо' }) })
    assert.equal(quiet.sent, `id=eq.${CP2}`)
    assert.equal(quiet.status, 204)
    // Запись защищённой колонки отказана до PostgREST (PostgREST её бы принял: стенд — владелец).
    for (const c of PROTECTED) {
      const body = Buffer.from(JSON.stringify({ name: 'x', [c]: c === 'focus_data' || c === 'focus_details' ? {} : (c.includes('date') || c.includes('imported') ? '2026-01-01' : 'x') }))
      assert.match(g.guardBody(cfg, { kind: 'table', name: 'counterparties', method: 'POST', body, contentType: 'application/json' }) || '', new RegExp(c))
    }
  })

  // Весь путь: шлюз (registerDbGateway) → его проверки → внутренний токен → этот же PostgREST. Права разделов открыты: единственный барьер — проверка колонок.
  it('шлюз целиком на настоящем PostgREST: плохое не отдаётся ни администратору, ни анониму; хорошее работает', async (t) => {
    const { default: Fastify } = await import(path.join(SERVER, 'node_modules', 'fastify', 'fastify.js'))
    const { registerDbGateway, createInternalTokens } = await import(path.join(SERVER, 'src', 'routes', 'dbGateway.js'))
    const { rightsFromRow } = await import(path.join(SERVER, 'src', 'lib', 'sectionRights.js'))
    const ALL = ['select', 'insert', 'update', 'delete']
    const allow = { tables: Object.fromEntries(TABLES.map((t) => [t, { anon: ['select'], authenticated: ALL }])), rpc: {} }
    const app = Fastify({ logger: false })
    registerDbGateway(app, {
      config: { dbGateway: { upstream: url }, auth: {} }, gatewayOn: true, allow,
      mint: createInternalTokens({ secret: JWT_SECRET, dbRole: 'postgres' }),
      sectionMap: { tables: {}, rpc: {} },
      sectionRights: { get: async () => rightsFromRow({ role: 'admin', is_approved: true, perms: {} }) },
      principal: { resolve: async (request) => (request.headers['x-test-user'] ? { kind: 'user', user: { id: '11111111-1111-4111-8111-111111111111', email: '' } } : { kind: 'anon' }) },
    })
    await app.ready()
    gateway = app
    const call = (who, method, urlPath, { body, headers = {} } = {}) => app.inject({
      method, url: urlPath, payload: body, headers: { ...(who ? { 'x-test-user': '1' } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    })
    const stat = { refused: 0, total: 0 }
    const failed = []
    for (const who of ['admin', null]) {
      for (const [table, templates] of [['counterparties', BAD_ROOT], ['tenders', BAD_EMBED], ['projects', BAD_MANY], ['tenders', BAD_KEY], ['tenders', BAD_UNRESOLVED]]) {
        for (const [column, query] of everyBad(templates)) {
          stat.total += 1
          const res = await call(who, 'GET', `/api/db/${table}?${query}`)
          if (res.statusCode >= 400) stat.refused += 1 // шлюз (401, 403, 400) или PostgREST
          else failed.push(`${who}: ${table}?${query} (${column}) → ${res.statusCode}`)
        }
      }
    }
    assert.deepEqual(failed, [])
    t.diagnostic(`через шлюз: плохих запросов ${stat.total}, отказано ${stat.refused}`)
    assert.ok(stat.total >= 800 && stat.refused === stat.total, JSON.stringify(stat))
    for (const { table, query, rewrites } of GOOD) {
      for (const who of ['admin', null]) {
        // Аноним — недоверенный профиль шлюза (простые условия, без связей в select): связи и or ему и так закрыты.
        if (!who && (query.includes('(') || /ilike|(?:^|&)(?:or|and)=/.test(query))) continue
        const res = await call(who, 'GET', `/api/db/${table}?${query}`)
        assert.equal(res.statusCode, 200, `${who}: ${table}?${query} → ${res.body.slice(0, 160)}`)
        assert.deepEqual(leaks(res.json()), [], `${who}: ${table}?${query}`)
        if (rewrites && table === 'counterparties') for (const row of res.json()) assert.deepEqual(Object.keys(row).filter((k) => k !== 'counterparty_contacts').sort(), [...columns].sort())
      }
    }
    // Запись: ответ — перечень; тело с защищённым ключом отказано шлюзом до PostgREST.
    const post = await call('admin', 'POST', '/api/db/counterparties', { body: JSON.stringify({ name: 'Вымышленный шлюзовой' }), headers: { prefer: 'return=representation' } })
    assert.equal(post.statusCode, 201, post.body)
    assert.deepEqual(Object.keys(post.json()[0]).sort(), [...columns].sort())
    for (const c of PROTECTED) {
      const bad = await call('admin', 'POST', '/api/db/counterparties', { body: JSON.stringify({ name: 'x', [c]: null }) })
      assert.equal(bad.statusCode, 403, c)
    }
    // Формы адреса и функции от строки — по настоящему сокету: app.inject сам отрезал бы всё после «#».
    await app.listen({ port: 0, host: '127.0.0.1' })
    const wire = (who, target) => new Promise((resolve, reject) => {
      const socket = net.connect(app.server.address().port, '127.0.0.1', () => {
        socket.write(`GET ${target} HTTP/1.1\r\nhost: x\r\n${who ? 'x-test-user: 1\r\n' : ''}connection: close\r\n\r\n`)
      })
      let data = ''
      socket.setEncoding('utf8')
      socket.on('data', (c) => { data += c })
      socket.on('error', reject)
      socket.on('close', () => resolve({ status: Number(data.split(' ')[1]), body: data.slice(data.indexOf('\r\n\r\n') + 4) }))
    })
    const passed = await wire('admin', '/api/db/counterparties?select=id,name')
    assert.equal(passed.status, 200, `сокет доходит до шлюза: ${passed.body.slice(0, 160)}`)
    for (const who of ['admin', null]) {
      for (const [table, query] of [...BAD_WIRE, ...BAD_FUNCTIONS, ['tenders', 'select=id,peek(id,ogrn)']]) {
        const res = await wire(who, `/api/db/${table}?${query}`)
        if (!(res.status >= 400)) failed.push(`${who}: ${table}?${query} → ${res.status}`)
      }
    }
    assert.deepEqual(failed, [])
    // Имя колонки с NUL и функция от строки в записи: отказ шлюза, строка не меняется.
    for (const body of ['{"name":"x","ogrn\\u0000":"9"}', '[{"name":"x"},{"name":"x","full_name\\u0000zz":"9"}]']) {
      const res = await call('admin', 'POST', '/api/db/counterparties', { body })
      assert.equal(res.statusCode, 400, body)
    }
    const back = await call('admin', 'POST', '/api/db/counterparties?select=id,to_jsonb', { body: JSON.stringify({ name: 'x' }), headers: { prefer: 'return=representation' } })
    assert.equal(back.statusCode, 403, back.body)
    const count = await rawGet('counterparties', `name=eq.${encodeURIComponent('x')}&select=id`)
    assert.equal(count.json.length, 0, 'отказанная запись в базу не дошла')
  })
})
