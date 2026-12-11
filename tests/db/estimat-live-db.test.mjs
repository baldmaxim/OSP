// Э4а: живые ВОР EstiMat, только Яндекс. Временный слепок схемы прода без данных, две очередности миграций.
// Для новых таблиц и функций проверяем именно учётку-владельца без superuser/BYPASSRLS; заготовка
// остального Яндекса не заменяет проверку migrate.sh на подтверждённой копии (Э10). Люди/данные вымышлены.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from './lib/stand.mjs'
import { candidateMigrations } from './lib/rights.mjs'

const NAME = '20270319_estimat_live_vor'
const E1 = '20270317_tender_estimate_versions'
const E2 = '20270318_tender_estimate_consumers'
const ya = name => path.join(ROOT, 'migration', 'yandex', name + '.sql')
const read = name => fs.readFileSync(name, 'utf8')
const mig = ya(NAME)
const check = ya(NAME + '.check')
const backup = path.join(ROOT, 'migration', 'backup', 'checks', NAME + '.sql')
const rollback = path.join(ROOT, 'migration', 'rollback', NAME + '_rollback.sql')
const tables = ['estimat_bindings', 'tender_vor_slots', 'estimat_vor_links', 'estimat_live_sources',
  'estimat_vor_bases', 'estimat_vor_releases', 'estimat_kp_basis', 'integration_requests']
const e2Present = fs.existsSync(ya(E2))
const skip = process.env.ESTIMAT_TEST_STATIC_ONLY === '1' ? 'только статические проверки' : skipReason()
const code = text => text.replace(/--.*$/gm, '')
const id = n => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0')
const U = { admin: id(1), editA: id(2), viewA: id(3), editB: id(4), vorA: id(5), mat: id(6), contractor: id(7),
  blocked: id(8), pending: id(9), unknown: id(10), noScope: id(11), none: id(12) }
const O = { a: id(21), b: id(22), empty: id(23) }
const P = { a: id(31), b: id(32), changed: id(33) }
const T = { a: id(41), b: id(42), mat: id(43), plain: id(44) }
const S = { a: id(51), b: id(52), a2: id(53) }
const L = { a: id(61), b: id(62), a2: id(63) }
const B = { start: id(71), ack: id(72), release: id(73), other: id(74), release2: id(75) }
const R = { a: id(81), pending: id(82), second: id(83) }
const V = { a: id(91), b: id(92), a2: id(93) }
const EST = id(100), CP = id(101), KEY = id(102), COR = id(103), REQ = id(104), DOC = id(105), LEGACY = id(106)
const SHA = '1'.repeat(64), TOKEN = 'sha256:' + SHA, TOKEN2 = 'sha256:' + '2'.repeat(64)
const q = v => v == null ? 'null' : "'" + String(v).replaceAll("'", "''") + "'"
const schema = 'osp_private.'
const insert = (table, fields, values) => `insert into ${schema}${table} (${fields}) values (${values})`
const fn = call => 'select osp_private.' + call
const binding = (obj, project, projectCode = 'К-1', name = 'Тестовый проект') =>
  fn(`estimat_binding_set(${q(obj)},${q(project)},${q(projectCode)},${q(name)})`)
const live = (obj, flag) => fn(`estimat_binding_live_set(${q(obj)},${flag})`)
const del = obj => fn(`estimat_binding_delete(${q(obj)})`)
const tender = (t, kind, project = null) => fn(`estimat_tender_require(${q(t)},${q(kind)},${q(project)})`)
const linkRequire = (l, kind) => fn(`estimat_link_require(${q(l)},${q(kind)})`)
const slot = (s, t, group = null) => insert('tender_vor_slots', 'id,tender_id,name,created_via,created_by,version_group_id',
  `${q(s)},${q(t)},'Ведомость','tender',${q(U.editA)},${q(group)}`)
const link = (l, s, t, o, p, v, e = EST) => insert('estimat_vor_links',
  'id,slot_id,tender_id,object_id,project_id,estimate_id,source_vor_id,source_vor_no,source_name,linked_by,linked_via',
  `${q(l)},${q(s)},${q(t)},${q(o)},${q(p)},${q(e)},${q(v)},1,'ВОР',${q(U.editA)},'tender'`)
const source = (v, p, e = EST) => insert('estimat_live_sources',
  'source_vor_id,project_id,estimate_id,status,content_token,price_token,hash_schema_version,checked_at,ok_at,payload,payload_sha256,name,archived,deletion_marked',
  `${q(v)},${q(p)},${q(e)},'ok',${q(TOKEN)},${q(TOKEN2)},4,now(),now(),decode('1f8b','hex'),${q(SHA)},'ВОР',false,false`)
const basis = (b, l, kind, token = TOKEN, rows = '[]') => insert('estimat_vor_bases',
  'id,link_id,kind,content_token,price_token,hash_schema_version,source_name,source_archived,source_deletion_marked,filters,rows,reviewed_by',
  `${q(b)},${q(l)},${q(kind)},${q(token)},${q(TOKEN2)},4,'ВОР',false,false,'{}',${q(rows)},${q(U.editA)}`)
const release = (r, s, l, seq, token = TOKEN) => insert('estimat_vor_releases',
  'id,slot_id,link_id,seq,content_token,generator_version,created_by',
  `${q(r)},${q(s)},${q(l)},${seq},${q(token)},'v1',${q(U.editA)}`)
const ready = (r, b) => `update ${schema}estimat_vor_releases set status='ready',basis_id=${q(b)},
  s3_key=${q('estimat-releases/' + T.a + '/' + S.a + '/' + r + '.xlsx')},file_sha256=${q(SHA)},file_size=32,snapshot_sha256=${q(SHA)}
  where id=${q(r)}`
const kp = (t, s, r) => insert('estimat_kp_basis', 'tender_id,counterparty_id,slot_id,release_id,source,recorded_by',
  `${q(t)},${q(CP)},${q(s)},${q(r)},'staff_upload',${q(U.editA)}`)

describe('Живые ВОР: статический каркас и закрытость шлюза', () => {
  it('только Яндекс; миграция чистый SQL; закрытые таблицы, все definer с фиксированным search_path', () => {
    const sql = read(mig)
    assert.equal(fs.existsSync(path.join(ROOT, 'supabase', 'migrations', NAME + '.sql')), false)
    assert.doesNotMatch(code(sql), /^\s*(begin|commit|rollback|start transaction)\s*;/im)
    assert.doesNotMatch(code(sql), /^\s*\\/m)
    assert.doesNotMatch(code(sql), /\bconcurrently\b|\bto\s+(authenticated|anon|service_role)\b/i)
    assert.doesNotMatch(sql, /^--\s*osp:allow\b/m)
    assert.deepEqual([...sql.matchAll(/CREATE TABLE IF NOT EXISTS osp_private\.(\w+)/g)].map(m => m[1]).sort(), [...tables].sort())
    const defs = [...sql.matchAll(/^CREATE OR REPLACE FUNCTION osp_private\.(\w+)\([\s\S]*?AS \$\$/gm)]
    assert.ok(defs.length >= 17)
    for (const [def, name] of defs) {
      assert.match(def, /SECURITY DEFINER/, name)
      assert.match(def, /SET search_path = pg_catalog, pg_temp/, name)
      assert.match(def, /SET application_name = 'osp:internal'/, name)
    }
    assert.doesNotMatch(code(sql), /ALTER TABLE\s+osp_private\.api_keys|ALTER TABLE\s+public\.tender_estimate/i)
  })
  it('шлюз, карта разделов и оба списка подрядчика не публикуют ни таблицы, ни функции интеграции', () => {
    for (const name of ['allow.json', 'db-sections.json', 'allow-contractor.json', 'allow-self-contractor.json']) {
      const data = JSON.parse(read(path.join(ROOT, 'server', 'osp-api', 'src', 'data', name)))
      const keys = [...Object.keys(data.tables ?? {}), ...Object.keys(data.rpc ?? {})]
      assert.ok(keys.every(k => !/^estimat_|^tender_vor_slots$|^integration_requests$/.test(k)), name)
    }
  })
  it('проверки одинаковы и только читают каталог; откат без CASCADE и без удаления чужих таблиц', () => {
    assert.equal(read(check), read(backup))
    assert.doesNotMatch(code(read(backup)).replace(/'(?:[^']|'')*'/g, "''"), /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke)\b/i)
    const rb = code(read(rollback))
    assert.doesNotMatch(rb, /\bCASCADE\b|\bTRUNCATE\b|DELETE FROM public\.|DROP TABLE IF EXISTS public\./i)
    assert.match(rb, /ACCESS EXCLUSIVE MODE/)
    assert.match(rb, /IF has_rows THEN/)
  })
})

describe('Живые ВОР: временная база Яндекса с синтетикой', { skip, timeout: 900000 }, () => {
  let db
  let database = 'postgres'
  const run = (sql, { dbName = database, owner = false, uid = null, role = 'authenticated', internal = false, raw = false } = {}) => {
    const claim = JSON.stringify({ role, ...(uid ? { sub: uid } : {}) })
    const prefix = owner ? 'SET ROLE e4_owner;\n' : ''
    const wrapped = raw ? prefix + sql : `BEGIN;\n${prefix}SET LOCAL application_name = '${internal ? 'osp:internal' : 'osp-api'}';
      SET LOCAL "request.jwt.claims" = '${claim}';\n${sql.trim().replace(/;?$/, ';')}\nCOMMIT;`
    const res = spawnSync('psql', ['-h', '127.0.0.1', '-p', String(db.port), '-U', 'postgres', '-d', dbName,
      '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
      input: '\\set VERBOSITY verbose\nSET client_min_messages=warning;\n' + wrapped,
      encoding: 'utf8', env: { ...process.env, PGPASSWORD: '', PGSSLMODE: 'disable' }, maxBuffer: 64 * 1024 * 1024 })
    const m = (res.stderr || '').match(/ERROR:\s+(?:([0-9A-Z]{5}):\s+)?(.*)/)
    return { ok: res.status === 0, out: (res.stdout || '').trim(), code: m?.[1], message: m?.[2] ?? res.stderr }
  }
  const must = (sql, opts) => {
    const r = run(sql, opts)
    assert.ok(r.ok, `${r.code}: ${r.message}`)
    return r.out
  }
  const bad = (sql, expect, opts) => {
    const r = run(sql, opts)
    assert.equal(r.ok, false, `ожидалась ошибка: ${sql}`)
    assert.equal(r.code, expect, r.message)
    return r.message
  }
  const as = (uid, sql) => must(sql, { owner: true, uid })
  const asJson = (uid, sql) => JSON.parse(as(uid, sql))
  const denied = (uid, sql, sqlstate, message, role = 'authenticated') =>
    assert.equal(bad(sql, sqlstate, { owner: true, uid, role }), message)
  const internal = sql => must(sql, { owner: true, internal: true })
  const invalid = (sql, sqlstate = '23514') => bad(sql, sqlstate, { owner: true, internal: true })
  const apply = () => internal(read(mig))
  const rb = () => must(read(rollback), { owner: true, raw: true })
  const checkOk = () => {
    for (const f of [check, backup]) {
      const out = internal(read(f))
      assert.equal(out.split('\n').length, 8, out)
      assert.doesNotMatch(out, /^FAIL/m, out)
    }
  }
  const state = l => internal(`select state from osp_private.estimat_vor_links where id=${q(l)}`)
  const tableCount = table => Number(internal('select count(*) from osp_private.' + table))
  const e1 = () => must(read(ya(E1)), { internal: true })
  const e2 = () => { if (e2Present) must(read(ya(E2)), { internal: true }) }
  // Два реальных сеанса psql с управляемыми моментами выполнения; ждём подтверждённый
  // блокировкой запрос, а не предполагаем момент захвата по sleep.
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  const session = () => {
    const child = spawn('psql', ['-h','127.0.0.1','-p',String(db.port),'-U','postgres','-d',database,
      '-X','-q','-At','-v','ON_ERROR_STOP=1'], { env: { ...process.env, PGPASSWORD: '', PGSSLMODE: 'disable' } })
    let out = '', err = ''
    child.stdout.on('data', d => { out += String(d) })
    child.stderr.on('data', d => { err += String(d) })
    const finished = new Promise(resolve => child.on('close', resolve))
    const waitFor = async (predicate, message) => {
      for (let i = 0; i < 200; i++) {
        if (predicate()) return
        if (child.exitCode !== null) throw new Error('Сеанс завершился: ' + child.exitCode + ' ' + err)
        await pause(25)
      }
      throw new Error(message + ': ' + err)
    }
    return {
      async marker(text, mark) {
        child.stdin.write(text + '\n\\echo ' + mark + '\n')
        await waitFor(() => out.includes(mark), 'Нет отметки ' + mark)
        return out
      },
      pid() { return Number(out.split('\n').find(l => /^\d+$/.test(l))) },
      async waitLock(event = null) {
        const pid = this.pid()
        assert.ok(Number.isInteger(pid) && pid > 0)
        const condition = event === null ? "wait_event_type='Lock'" : `wait_event_type='Lock' and wait_event=${q(event)}`
        await waitFor(() => must(`select coalesce(${condition},false)::text from pg_stat_activity where pid=${pid}`) === 'true',
          'Нет ожидаемой блокировки' + (event ? ' ' + event : ''))
      },
      end(text) { child.stdin.end(text + '\n') },
      async ok() { assert.equal(await finished, 0, err) },
      async stop() { if (child.exitCode === null) { child.stdin.destroy(); child.kill(); await finished } },
    }
  }
  const sessionBegin = "begin; set local role e4_owner; set local application_name='osp:internal'; set local statement_timeout='15s';"
  const oldDigest = () => must(`select row(i.id,i.tender_id,i.estimate_name,i.cost_name,i.work_volume,p.counterparty_id,p.unit_price_works)::text
    from public.tender_estimate_items i join public.tender_counterparty_proposals p on p.estimate_item_id=i.id where i.id=${q(LEGACY)}`,
  { internal: true })

  before(() => {
    db = startSnapshot()
    for (const m of [...appliedAfter(), ...candidateMigrations()]) psqlAt(db.port, null, {
      file: path.join(ROOT, m.includes('/') ? m : 'supabase/migrations/' + m) })
    // Один настоящий владелец новых объектов и тех публичных таблиц, которые читает/запирает каркас.
    // Политики слепка Supabase дополняются пропуском, имитирующим load-single-owner.sql.
    must(`
      create role e4_owner nologin nosuperuser nobypassrls nocreaterole;
      create schema if not exists osp_private authorization e4_owner;
      alter schema osp_private owner to e4_owner;
      create schema if not exists osp_meta;
      create table if not exists osp_meta.policy_roles (schema_name text,table_name text,policy_name text,roles text[],
        primary key(schema_name,table_name,policy_name));
      create or replace function osp_private.bypass() returns boolean language sql stable as
        $$ select coalesce(current_setting('application_name',true),'')='osp:internal' or coalesce(auth.role(),'')='service_role' $$;
      create or replace function osp_private.role_in(variadic p_roles text[]) returns boolean language sql stable as
        $$ select coalesce(nullif(auth.role(),''),'anon')=any(p_roles) $$;
      grant usage on schema auth,public to e4_owner;
      grant execute on function public.osp_can(text,text),public.is_admin(),auth.uid(),auth.role() to e4_owner;
      do $$ declare t text; begin
        foreach t in array array['objects','tenders','s3_documents','user_roles','roles','counterparties'] loop
          execute format('alter table public.%I owner to e4_owner',t);
          execute format('alter table public.%I enable row level security',t);
          execute format('alter table public.%I force row level security',t);
          execute format('create policy e4_test_internal on public.%I for all to public using ((select osp_private.bypass())) with check ((select osp_private.bypass()))',t);
        end loop;
      end $$;`)
    const scope = read(ya('20270120_object_scope_files'))
    must(scope.slice(0, scope.indexOf('-- ── 2. Договоры и привязанное к ним')))
    // Реальные зависимости файлов и ключей. Для файла нужен именно столбец группы; версия файла
    // в полном объёме будет проверена в Э8. Остальной код 20270307 здесь не применяется.
    must('alter table public.s3_documents add column if not exists version_group_id uuid')
    internal(read(ya('20261111_api_keys')))
    if (e2Present) {
      // Реестр Яндекса по состоянию перед Э2, как в отдельном тесте Э2: функции фильтров уже
      // отвязаны от MV загрузчиком, а формула реестра — 20270301.
      must(`alter materialized view public.kp_rates_registry_mv set schema osp_private;
        alter table public.counterparties add column if not exists registered_via text;`)
      const manual = read(ya('20261122_kp_registry_manual_sources'))
      const a = manual.indexOf('CREATE OR REPLACE FUNCTION osp_private.view_kp_manual_rates()')
      must(manual.slice(a, manual.indexOf('$$;', a) + 3))
      must(read(ya('20261201_contractor_access')))
      const registry = read(ya('20270301_bid_site_pricing'))
      const from = registry.indexOf('DROP MATERIALIZED VIEW IF EXISTS')
      const end = registry.indexOf('-- ── 6. Список шлюза', from)
      const filters = registry.indexOf('CREATE OR REPLACE FUNCTION osp_private.view_kp_rates_registry_filter_counterparties()', from)
      must(registry.slice(filters, end))
      must(`create or replace view public.kp_rates_registry_filter_counterparties as select * from osp_private.view_kp_rates_registry_filter_counterparties();
        create or replace view public.kp_rates_registry_filter_objects as select object_id,object_name::varchar(255) from osp_private.view_kp_rates_registry_filter_objects();`)
      must(registry.slice(from, end))
    }
    // До миграции проверка не падает, после — все OK. Проверяем отказ без обязательной зависимости.
    assert.match(internal(read(check)), /^FAIL/m)
    must('alter function public.osp_can(text,text) rename to osp_can_e4_away')
    assert.equal(bad(read(mig), '42883', { owner: true, internal: true }).includes('Живые ВОР требуют'), true)
    must('alter function public.osp_can_e4_away(text,text) rename to osp_can')
    apply(); checkOk(); apply(); checkOk()
    assert.equal(tables.reduce((n, t) => n + tableCount(t), 0), 0)
    rb(); rb()
    assert.match(internal(read(check)), /^FAIL/m)
    must(`
      insert into public.counterparties(id,name) values(${q(CP)},'ООО Синтетика');
      insert into public.objects(id,name,address) values(${q(O.a)},'Объект А','А'),(${q(O.b)},'Объект Б','Б'),(${q(O.empty)},'Объект В','В');
      insert into public.roles(key,label,is_system,object_scoped) values ('admin','Администратор',true,false),
        ('e4_edit','Правка тендеров',false,true),('e4_view','Просмотр тендеров',false,true),
        ('e4_vor','ВОР и РД',false,true),('e4_mat','Только материалы',false,false),('contractor','Подрядчик',true,false),
        ('e4_none','Без раздела',false,false) on conflict(key) do nothing;
      insert into public.role_permissions(role,section,can_view,can_edit) values
        ('e4_edit','tenders',true,true),('e4_view','tenders',true,false),('e4_vor','vors',true,true),
        ('e4_mat','tenders_materials',true,true),('contractor','tenders',true,true) on conflict do nothing;
      insert into public.user_roles(user_id,role,is_approved,is_blocked,counterparty_id,object_ids) values
        (${q(U.admin)},'admin',true,false,null,'{}'),(${q(U.editA)},'e4_edit',true,false,null,array[${q(O.a)}]::uuid[]),
        (${q(U.viewA)},'e4_view',true,false,null,array[${q(O.a)}]::uuid[]),(${q(U.editB)},'e4_edit',true,false,null,array[${q(O.b)}]::uuid[]),
        (${q(U.vorA)},'e4_vor',true,false,null,array[${q(O.a)}]::uuid[]),(${q(U.mat)},'e4_mat',true,false,null,'{}'),
        (${q(U.contractor)},'contractor',true,false,${q(CP)},'{}'),(${q(U.blocked)},'admin',false,true,null,'{}'),
        (${q(U.pending)},'admin',false,false,null,'{}'),(${q(U.noScope)},'e4_edit',true,false,null,'{}'),
        (${q(U.none)},'e4_none',true,false,null,'{}');
      insert into public.tenders(id,work_description,object_id,status) values
        (${q(T.a)},'ВОР A',${q(O.a)},'Идет тендерная процедура'),(${q(T.b)},'ВОР Б',${q(O.b)},'Подготовка ВОР'),
        (${q(T.plain)},'Обычный',${q(O.empty)},'Заявка на тендер');
      insert into public.tenders(id,work_description,object_id,status,tender_type,parent_tender_id)
        values(${q(T.mat)},'Материалы',${q(O.a)},'Идет тендерная процедура','materials',${q(T.a)});
      insert into public.tender_estimate_items(id,tender_id,estimate_name,row_number,cost_name,unit,work_volume)
        values(${q(LEGACY)},${q(T.a)},'Ручная ВОР',1,'Монтаж','м',10);
      insert into public.tender_counterparty_proposals(tender_id,counterparty_id,estimate_item_id,unit_price_works,total_works)
        values(${q(T.a)},${q(CP)},${q(LEGACY)},123,1230);`, { internal: true })
    must('CREATE DATABASE e4_reverse WITH TEMPLATE postgres', { raw: true, dbName: 'template1' })
    const before = oldDigest()
    // Старый порядок (Э1/Э2 уже есть) и обратный (Э4 до Э1/Э2).
    e1(); e2(); apply(); checkOk()
    assert.equal(oldDigest(), before, 'Э4 не трогает прежнюю строку и КП на ней')
    database = 'e4_reverse'
    apply(); e1(); e2(); checkOk()
    assert.equal(oldDigest(), before)
    assert.equal(must(`select count(*) from public.tender_estimate_versions where tender_id=${q(T.a)}`), '1')
    database = 'postgres'
  })
  after(() => db?.stop())

  it('RLS/DEFINER именно под владельцем без superuser и с закрытой схемой; нет схемы копии', () => {
    assert.equal(as(U.admin, "select (not rolsuper and not rolbypassrls)::text from pg_roles where rolname=current_user"), 'true')
    assert.equal(as(U.admin, `select count(*) from pg_class where relname in (${tables.map(q).join(',')})
      and relowner=current_user::regrole and relrowsecurity and relforcerowsecurity`), '8')
    assert.equal(as(U.admin, "select has_schema_privilege('public','osp_private','USAGE')::text"), 'false')
    checkOk()
    assert.equal(internal("select scopes::text from osp_private.api_keys where false"), '')
    invalid(insert('api_keys', 'name,key_prefix,key_hash,scopes', `'Нельзя','x',${q(SHA)},array['estimat']`))
  })

  it('активный администратор связывает 1:1; новая связь выключена, подписи и повтор не сбрасывают флаг', () => {
    const a = asJson(U.admin, binding(O.a, P.a))
    assert.deepEqual([a.objectId, a.projectId, a.boundBy, a.liveEnabled, a.changed], [O.a, P.a, U.admin, false, true])
    denied(U.admin, binding(O.b, P.a), 'EM409', 'project_taken')
    denied(U.admin, binding(id(999), P.a), 'EM404', 'not_found')
    denied(U.admin, binding(O.b, null), 'EM422', 'invalid')
    assert.deepEqual([asJson(U.admin, live(O.a, true)).changed, asJson(U.admin, live(O.a, true)).changed], [true, false])
    const updated = asJson(U.admin, binding(O.a, P.a, 'К-2', 'Новое имя'))
    assert.deepEqual([updated.liveEnabled, updated.changed, updated.projectCode, updated.boundAt], [true, false, 'К-2', a.boundAt])
    asJson(U.admin, binding(O.b, P.b))
    asJson(U.admin, live(O.b, true))
    const admin = asJson(U.admin, fn('estimat_admin_state()'))
    assert.deepEqual(Object.keys(admin).sort(), ['bindings', 'objects'])
    assert.equal(admin.bindings.length, 2)
    assert.equal(admin.objects.length, 3)
    assert.ok(!JSON.stringify(admin).includes('payload'))
    for (const uid of [U.editA, U.viewA, U.vorA, U.contractor, U.blocked, U.pending, U.unknown, null]) {
      denied(uid, fn('estimat_admin_state()'), 'EM403', 'forbidden')
      denied(uid, binding(O.empty, P.changed), 'EM403', 'forbidden')
      denied(uid, live(O.a, false), 'EM403', 'forbidden')
      denied(uid, del(O.a), 'EM403', 'forbidden')
    }
    denied(U.admin, fn('estimat_admin_state()'), 'EM403', 'forbidden', 'anon')
    assert.equal(as(U.admin, 'select count(*) from osp_private.estimat_bindings'), '0', 'владелец без отметки не читает напрямую')
    bad(insert('estimat_bindings', 'object_id,project_id,bound_by', `${q(O.empty)},${q(P.changed)},${q(U.admin)}`), '42501',
      { owner: true, uid: U.admin })
  })

  it('права: tenders ИЛИ vors, main, охват; нет обхода через материалы, чужого/неактивного actor', () => {
    for (const uid of [U.editA, U.vorA, U.admin]) {
      assert.equal(as(uid, tender(T.a, 'edit', P.a)), O.a)
      assert.equal(as(uid, tender(T.a, 'view')), O.a)
    }
    assert.equal(as(U.viewA, tender(T.a, 'view')), O.a)
    denied(U.viewA, tender(T.a, 'edit'), 'EM403', 'actor_forbidden')
    for (const uid of [U.mat, U.none, U.contractor, U.blocked, U.pending, U.unknown, null]) {
      denied(uid, tender(T.a, 'view'), 'EM403', 'actor_forbidden')
      assert.deepEqual(asJson(uid, fn('estimat_user_flags()')), { canView: false, canEdit: false, isAdmin: false })
    }
    for (const uid of [U.editB, U.noScope]) denied(uid, tender(T.a, 'view'), 'EM404', 'tender_not_found')
    denied(U.admin, tender(T.mat, 'view'), 'EM404', 'tender_not_found')
    denied(U.admin, tender(T.plain, 'edit'), 'EM409', 'project_mismatch')
    denied(U.editA, tender(T.a, 'edit', P.b), 'EM409', 'project_mismatch')
    asJson(U.admin, live(O.a, false))
    denied(U.editA, tender(T.a, 'edit'), 'EM409', 'object_not_enabled')
    asJson(U.admin, live(O.a, true))
  })

  it('проверка записи и изменение привязки/статуса не разъезжаются в двух транзакциях', async () => {
    const child = spawn('psql', ['-h','127.0.0.1','-p',String(db.port),'-U','postgres','-d',database,
      '-X','-q','-At','-v','ON_ERROR_STOP=1'], { env: { ...process.env, PGPASSWORD: '', PGSSLMODE: 'disable' } })
    let out = ''
    let err = ''
    child.stderr.on('data', d => { err += String(d) })
    const finished = new Promise(resolve => child.on('close', resolve))
    const locked = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('замок не получен: ' + err)), 5000)
      child.stdout.on('data', d => {
        out += String(d)
        if (out.includes('e4_LOCKED')) { clearTimeout(timer); resolve() }
      })
      child.on('close', n => { clearTimeout(timer); reject(new Error('сеанс завершился: ' + n + ' ' + err)) })
    })
    child.stdin.write(`begin; set local role e4_owner; set local application_name='osp-api';
      set local "request.jwt.claims"='${JSON.stringify({ sub: U.editA, role: 'authenticated' })}';
      ${tender(T.a, 'edit', P.a)};
      \\echo e4_LOCKED\n`)
    try {
      await locked
      bad("set local lock_timeout='100ms'; " + live(O.a, false), '55P03', { owner: true, uid: U.admin })
      bad(`set local lock_timeout='100ms'; update public.tenders set status='Завершен' where id=${q(T.a)}`,
        '55P03', { internal: true })
      child.stdin.end('commit;\n')
      assert.equal(await finished, 0, err)
    } finally {
      if (child.exitCode === null) { child.stdin.destroy(); child.kill(); await finished }
    }
    assert.equal(as(U.editA, tender(T.a, 'edit', P.a)), O.a)
  })

  it('связи и кэш: дедупликация, обе частичные UNIQUE, связь только со своим тендером/объектом/проектом/сметой', () => {
    internal([slot(S.a, T.a, S.a), slot(S.a2, T.a), slot(S.b, T.b), link(L.a, S.a, T.a, O.a, P.a, V.a),
      source(V.a, P.a), source(V.b, P.b), link(L.b, S.b, T.b, O.b, P.b, V.b),
      basis(B.start, L.a, 'start'), basis(B.other, L.b, 'start'),
      `update osp_private.estimat_vor_links set start_basis_id=${q(B.start)},ack_basis_id=${q(B.start)} where id=${q(L.a)}`
    ].join(';\n'))
    assert.equal(state(L.a), 'active')
    // Один источник может использоваться в разных тендерах одного проекта — опрашивать его надо один раз.
    internal([ `update public.tenders set object_id=${q(O.a)} where id=${q(T.plain)}`,
      slot(id(140), T.plain), link(id(141), id(140), T.plain, O.a, P.a, V.a)].join(';'))
    assert.equal(internal(`select count(*) from osp_private.estimat_vor_links where source_vor_id=${q(V.a)}`), '2')
    assert.equal(internal(`select count(*) from osp_private.estimat_live_sources where source_vor_id=${q(V.a)}`), '1')
    internal(`delete from public.tenders where id=${q(T.plain)}`)
    assert.equal(internal(`select count(*) from osp_private.estimat_live_sources where source_vor_id=${q(V.a)}`), '1')
    invalid(slot(id(999), T.mat))
    invalid(link(id(110), S.a, T.a, O.b, P.a, V.a))
    invalid(link(id(111), S.a, T.a, O.a, P.b, V.a))
    invalid(link(id(112), S.b, T.a, O.a, P.a, V.a))
    invalid(link(id(113), S.a, T.a, O.a, P.a, V.a), '23505')
    invalid(link(id(114), S.a2, T.a, O.a, P.a, V.a), '23505')
    invalid(link(id(115), S.a2, T.a, O.a, P.a, V.b), '23503', 'источник принадлежит другому проекту')
    invalid(link(id(116), S.a2, T.a, O.a, P.a, V.a2), '23503', 'кэш обязателен в той же транзакции')
    invalid(`update osp_private.estimat_live_sources set project_id=${q(P.b)} where source_vor_id=${q(V.a)}`)
    invalid(`update osp_private.estimat_vor_links set object_id=${q(O.b)} where id=${q(L.a)}`)
    invalid(`delete from osp_private.estimat_live_sources where source_vor_id=${q(V.a)}`, '23503')
    assert.equal(as(U.editA, linkRequire(L.a, 'view')), O.a)
    denied(U.editB, linkRequire(L.a, 'view'), 'EM404', 'tender_not_found')
    const snapshot = () => internal(`select row(etag,content_token,price_token,hash_schema_version,current_revision_id,
      name,archived,deletion_marked,ok_at,payload,payload_sha256)::text from osp_private.estimat_live_sources where source_vor_id=${q(V.a)}`)
    const last = snapshot()
    internal(`update osp_private.estimat_live_sources set status='error',error_code='timeout',fail_count=1,checked_at=now(),
      next_due_at=now()+interval '2 minutes',retry_after_until=now()+interval '1 minute' where source_vor_id=${q(V.a)}`)
    assert.equal(snapshot(), last, 'при сбое сохранились и тело, и все метаданные последнего успеха')
    invalid(`update osp_private.estimat_live_sources set payload=null where source_vor_id=${q(V.a)}`)
    invalid(`update osp_private.estimat_live_sources set payload=null,payload_sha256=null,etag=null,content_token=null,price_token=null,
      hash_schema_version=null,current_revision_id=null,name=null,archived=null,deletion_marked=null,ok_at=null
      where source_vor_id=${q(V.a)}`)
    invalid(`update osp_private.estimat_live_sources set payload=decode('ff','hex'),payload_sha256=${q('3'.repeat(64))},
      name='Не последний успех',archived=true,current_revision_id=${q(id(154))} where source_vor_id=${q(V.a)}`)
    invalid(`update osp_private.estimat_live_sources set content_token='не токен' where source_vor_id=${q(V.a)}`)
    assert.equal(snapshot(), last)
    const firstError = id(155)
    internal([insert('estimat_live_sources', 'source_vor_id,project_id,estimate_id,status,error_code,fail_count',
      `${q(firstError)},${q(P.a)},${q(EST)},'error','timeout',1`),
      `update osp_private.estimat_live_sources set checked_at=now(),fail_count=2 where source_vor_id=${q(firstError)}`,
      `delete from osp_private.estimat_live_sources where source_vor_id=${q(firstError)}`].join(';'))
    // Завершённая связь не занимает слот/источник и не оживает, история остаётся.
    internal([source(V.a2, P.a), link(L.a2,S.a2,T.a,O.a,P.a,V.a2),
      `update osp_private.estimat_vor_links set state='ended', end_reason='replaced',ended_at=now(),ended_by=${q(U.editA)}
        where id=${q(L.a2)}`, link(id(142),S.a2,T.a,O.a,P.a,V.a2)].join(';'))
    assert.equal(state(L.a2),'ended')
    invalid(`update osp_private.estimat_vor_links set state='active',end_reason=null,ended_at=null,ended_by=null where id=${q(L.a2)}`)
  })

  it('удаление последнего тендера и одновременная привязка одного источника: кэш не удаляется под новой связью', async () => {
    const vt = id(160), ta = id(161), tb = id(162), sa = id(163), sb = id(164), la = id(165), lb = id(166)
    const tc = id(167), sc = id(168), lc = id(169)
    must(`insert into public.tenders(id,object_id,work_description,status) values
      (${q(ta)},${q(O.a)},'Старый тендер','Подготовка ВОР'),(${q(tb)},${q(O.a)},'Новый тендер','Подготовка ВОР'),
      (${q(tc)},${q(O.a)},'Третий тендер','Подготовка ВОР')`, { internal:true })
    internal([slot(sa,ta),slot(sb,tb),slot(sc,tc),source(vt,P.a),link(la,sa,ta,O.a,P.a,vt)].join(';'))
    const attach = session(), deleting = session()
    try {
      // Источник уже есть, INSERT новой связи берёт KEY SHARE и ещё не завершился.
      await attach.marker(sessionBegin + link(lb,sb,tb,O.a,P.a,vt) + ';', 'e4_SOURCE_ATTACH')
      await deleting.marker(sessionBegin + 'select pg_backend_pid();', 'e4_SOURCE_DELETE_PID')
      deleting.end(`delete from public.tenders where id=${q(ta)}; commit;`)
      await deleting.waitLock() // уборка отложена до COMMIT и ждёт источник
      attach.end('commit;')
      await attach.ok(); await deleting.ok()
      assert.equal(internal(`select count(*) from osp_private.estimat_live_sources where source_vor_id=${q(vt)}`), '1')
      assert.equal(state(lb), 'active')
      // При отмене физического удаления нет отложенной уборки.
      must(`begin; set local application_name='osp:internal'; delete from public.tenders where id=${q(tb)}; rollback;`,
        { owner:true,raw:true })
      assert.equal(internal(`select count(*) from osp_private.estimat_live_sources where source_vor_id=${q(vt)}`), '1')
      // Даже ended связь удерживает кэш, но окончательное физическое удаление последнего тендера — нет.
      internal(`update osp_private.estimat_vor_links set state='ended',end_reason='unlinked',ended_at=now(),ended_by=${q(U.editA)} where id=${q(lb)}`)
      assert.equal(internal(`select count(*) from osp_private.estimat_live_sources where source_vor_id=${q(vt)}`), '1')
    } finally { await attach.stop(); await deleting.stop() }
    // Обратная очередь: уборка первой заперла и удалила кэш, новая привязка выполняет upsert
    // проверенного ответа (Э6 — до INSERT связи), дожидается COMMIT и восстанавливает запись.
    const cleanupFirst = session(), nextAttach = session()
    try {
      await cleanupFirst.marker(sessionBegin + `delete from public.tenders where id=${q(tb)}; set constraints all immediate;`, 'e4_CLEANUP_FIRST')
      await nextAttach.marker(sessionBegin + 'select pg_backend_pid();', 'e4_NEXT_ATTACH_PID')
      nextAttach.end(source(vt,P.a) + " on conflict(source_vor_id) do update set status='ok';" +
        link(lc,sc,tc,O.a,P.a,vt) + '; commit;')
      await nextAttach.waitLock()
      cleanupFirst.end('commit;')
      await cleanupFirst.ok(); await nextAttach.ok()
      assert.equal(state(lc), 'active')
      assert.equal(internal(`select count(*) from osp_private.estimat_live_sources where source_vor_id=${q(vt)}`), '1')
      internal(`delete from public.tenders where id=${q(tc)}`)
      assert.equal(internal(`select count(*) from osp_private.estimat_live_sources where source_vor_id=${q(vt)}`), '0')
    } finally { await cleanupFirst.stop(); await nextAttach.stop() }
  })

  it('конкурентное физическое удаление тендеров с общими источниками X,Y в обратном порядке не блокирует COMMIT встречным захватом', async () => {
    const ta = id(180), tb = id(181), x = id(182), y = id(183)
    const ax = id(184), ay = id(185), by = id(186), bx = id(187)
    must(`insert into public.tenders(id,object_id,work_description,status) values
      (${q(ta)},${q(O.a)},'Тендер X,Y','Подготовка ВОР'),(${q(tb)},${q(O.a)},'Тендер Y,X','Подготовка ВОР')`, { internal:true })
    internal([source(x,P.a),source(y,P.a),slot(ax,ta),slot(ay,ta),slot(by,tb),slot(bx,tb),
      link(id(188),ax,ta,O.a,P.a,x),link(id(189),ay,ta,O.a,P.a,y),
      link(id(190),by,tb,O.a,P.a,y),link(id(191),bx,tb,O.a,P.a,x)].join(';'))
    const a = session(), b = session()
    try {
      // Оба каскада уже удалили свои связи, но до отложенной уборки ни один не держит ряды источников.
      await a.marker(sessionBegin + `delete from public.tenders where id=${q(ta)};`, 'e4_DELETE_XY')
      await b.marker(sessionBegin + `select pg_backend_pid(); delete from public.tenders where id=${q(tb)};`, 'e4_DELETE_YX')
      const first = await a.marker(`set constraints all immediate;
        select 'e4_KEPT='||count(*) from osp_private.estimat_live_sources where source_vor_id in (${q(x)},${q(y)});`,
      'e4_XY_CLEANUP')
      assert.match(first, /e4_KEPT=2/, 'не удаляем кэш под ещё не завершённым каскадом другого тендера')
      b.end('commit;')
      // Вторая уборка ждёт общий mutex, а не начинает захватить источники в ином порядке.
      await b.waitLock('advisory')
      a.end('commit;')
      await a.ok(); await b.ok()
      assert.equal(internal(`select count(*) from osp_private.estimat_live_sources where source_vor_id in (${q(x)},${q(y)})`), '0')
      assert.equal(internal(`select count(*) from public.tenders where id in (${q(ta)},${q(tb)})`), '0')
    } finally { await a.stop(); await b.stop() }
  })

  it('базисы без цен неизменяемы; указатели не могут вести в другую связь или к неподходящему типу', () => {
    invalid(basis(id(120), L.a, 'ack', TOKEN, '[{"materials":[{"unitPrice":99}]}]'))
    invalid(basis(id(121), L.a, 'start'), '23505')
    internal(basis(B.ack, L.a, 'ack'))
    invalid(`update osp_private.estimat_vor_bases set rows='[{}]' where id=${q(B.ack)}`)
    invalid(`update osp_private.estimat_vor_bases set source_archived=true,source_deletion_marked=true,source_name='Новое имя' where id=${q(B.ack)}`)
    assert.equal(internal(`select row(source_name,source_archived,source_deletion_marked)::text from osp_private.estimat_vor_bases where id=${q(B.ack)}`),
      '(ВОР,f,f)')
    invalid(`delete from osp_private.estimat_vor_bases where id=${q(B.ack)}`)
    invalid(`update osp_private.estimat_vor_links set ack_basis_id=${q(B.other)} where id=${q(L.a)}`, '23503')
    invalid(`update osp_private.estimat_vor_links set start_basis_id=${q(B.ack)} where id=${q(L.a)}`)
    internal(`update osp_private.estimat_vor_links set ack_basis_id=${q(B.ack)} where id=${q(L.a)}`)
  })

  it('выпуски: seq, ready-уникальность, базис/токен и неизменяемость, публикация ровно один раз; КП только на опубликованный выпуск', () => {
    internal([release(R.a, S.a, L.a, 1), release(R.pending, S.a, L.a, 2), basis(B.release, L.a, 'release')].join(';'))
    invalid(release(id(130), S.b, L.a, 1), '23503')
    invalid(release(id(131), S.a, L.a, 1), '23505')
    invalid(`update osp_private.estimat_vor_links set last_release_id=${q(R.pending)} where id=${q(L.a)}`)
    invalid(ready(R.a, B.ack))
    invalid(`update osp_private.estimat_vor_releases set s3_key='чужой/файл.xlsx' where id=${q(R.pending)}`)
    invalid(kp(T.a, S.a, R.a))
    internal(ready(R.a, B.release))
    invalid(ready(R.pending, B.release), '23505')
    invalid(`update osp_private.estimat_vor_releases set status='pending' where id=${q(R.a)}`)
    invalid(`update osp_private.estimat_vor_releases set file_sha256=${q('2'.repeat(64))} where id=${q(R.a)}`)
    invalid(`update osp_private.estimat_vor_releases set s3_key='другой' where id=${q(R.a)}`)
    invalid(`delete from osp_private.estimat_vor_releases where id=${q(R.a)}`)
    invalid(kp(T.a, S.a, R.a))
    internal(`update osp_private.estimat_vor_links set last_release_id=${q(R.a)},ack_basis_id=${q(B.release)} where id=${q(L.a)}`)
    const publish = `update osp_private.estimat_vor_releases set published_at=now(),published_by=${q(U.admin)},s3_document_id=${q(DOC)} where id=${q(R.a)}`
    invalid(publish)
    internal(`insert into public.s3_documents(id,owner_type,owner_id,s3_key,file_name,doc_category,version_group_id)
      values(${q(DOC)},'tender',${q(T.a)},'tenders/test.xlsx','Тест.xlsx','vor_statement',${q(S.a)})`)
    internal(publish)
    invalid(`update osp_private.estimat_vor_releases set published_by=${q(U.editA)} where id=${q(R.a)}`)
    invalid(kp(T.b, S.a, R.a), '23503')
    invalid(kp(T.a, S.b, R.a))
    internal(kp(T.a, S.a, R.a))
    invalid(kp(T.a, S.a, R.a), '23505')
    internal(`update osp_private.estimat_vor_releases set status='failed' where id=${q(R.pending)}`)
    invalid(ready(R.pending, B.release))
    internal(`delete from osp_private.estimat_vor_releases where id=${q(R.pending)}`)
  })

  it('статусы, выключение, замена/удаление binding, soft delete и смена объекта не теряют историю и не опрашивают чужой проект', () => {
    for (const status of ['Завершен', 'Перезапуск', 'Приостановка тендера', 'Подведение итогов']) {
      internal(`update public.tenders set status=${q(status)} where id=${q(T.a)}`)
      assert.equal(state(L.a), ['Завершен', 'Перезапуск'].includes(status) ? 'frozen' : 'active')
      assert.equal(as(U.editA, linkRequire(L.a, 'view')), O.a)
      if (status === 'Подведение итогов') assert.equal(as(U.editA, linkRequire(L.a, 'edit')), O.a)
      else denied(U.editA, tender(T.a, 'edit'), 'EM409', 'tender_not_active')
    }
    internal(`update public.tenders set deleted_at=now() where id=${q(T.a)}`)
    assert.equal(state(L.a), 'frozen')
    internal(`update public.tenders set deleted_at=null where id=${q(T.a)}`)
    assert.equal(state(L.a), 'active')
    internal(`update osp_private.tender_vor_slots set archived_at=now() where id=${q(S.a)}`)
    assert.equal(state(L.a), 'frozen')
    internal(`update osp_private.tender_vor_slots set archived_at=null where id=${q(S.a)}`)
    assert.equal(state(L.a), 'active')
    asJson(U.admin, live(O.a, false))
    assert.equal(state(L.a), 'frozen')
    asJson(U.admin, live(O.a, true))
    assert.equal(state(L.a), 'active')
    assert.equal(asJson(U.admin, binding(O.a, P.changed)).liveEnabled, false)
    assert.equal(state(L.a), 'frozen')
    asJson(U.admin, live(O.a, true))
    assert.equal(state(L.a), 'frozen', 'даже включённый новый проект не оживляет прежний источник')
    denied(U.editA, linkRequire(L.a, 'edit'), 'EM409', 'project_mismatch')
    assert.equal(asJson(U.admin, del(O.a)).deleted, true)
    assert.equal(asJson(U.admin, del(O.a)).deleted, false)
    assert.equal(state(L.a), 'frozen')
    asJson(U.admin, binding(O.a, P.a))
    assert.equal(state(L.a), 'frozen')
    asJson(U.admin, live(O.a, true))
    assert.equal(state(L.a), 'active')
    internal(`update public.tenders set object_id=${q(O.b)} where id=${q(T.a)}`)
    assert.equal(state(L.a), 'frozen')
    denied(U.editA, linkRequire(L.a, 'view'), 'EM404', 'tender_not_found')
    denied(U.editB, linkRequire(L.a, 'view'), 'EM404', 'tender_not_found')
    assert.equal(as(U.admin, linkRequire(L.a, 'view')), O.a)
    internal(`update public.tenders set object_id=${q(O.a)} where id=${q(T.a)}`)
    assert.equal(state(L.a), 'active')
    assert.equal(tableCount('estimat_kp_basis'), 1)
    assert.equal(tableCount('estimat_vor_releases'), 1)
  })

  it('пересчёт frozen при конкурентном открытии тендера и выключении привязки видит последнее изменение', async () => {
    internal(`update public.tenders set status='Завершен' where id=${q(T.a)}`)
    assert.equal(state(L.a), 'frozen')
    const disabling = session(), editing = session()
    try {
      const adminClaims = JSON.stringify({ sub: U.admin, role:'authenticated' })
      await disabling.marker(sessionBegin + `set local "request.jwt.claims"='${adminClaims}'; ${live(O.a,false)};`, 'e4_BINDING_LOCK')
      // Даже если связь уже frozen, первое изменение держит её ряд; открытие не должно взять старый live_enabled=true.
      await editing.marker(sessionBegin + 'select pg_backend_pid();', 'e4_STATUS_EDIT_PID')
      editing.end(`update public.tenders set status='Подведение итогов' where id=${q(T.a)}; commit;`)
      await editing.waitLock()
      disabling.end('commit;')
      await disabling.ok(); await editing.ok()
      assert.equal(state(L.a), 'frozen')
      denied(U.editA, tender(T.a,'edit'), 'EM409', 'object_not_enabled')
      asJson(U.admin, live(O.a,true))
      assert.equal(state(L.a), 'active')
    } finally { await disabling.stop(); await editing.stop() }
  })

  it('штатное физическое удаление объекта и параллельная правка статуса тендера не входят во встречный дедлок', async () => {
    const editing = session(), deleting = session()
    try {
      // Правка удерживает ряд тендера. DELETE получает ряд объекта и ждёт штатный FK ON DELETE SET NULL.
      await editing.marker(sessionBegin + `select id from public.tenders where id=${q(T.b)} for update;`, 'e4_TENDER_LOCK')
      await deleting.marker(sessionBegin + 'select pg_backend_pid();', 'e4_OBJECT_DELETE_PID')
      deleting.end(`delete from public.objects where id=${q(O.b)}; commit;`)
      await deleting.waitLock()
      // AFTER UPDATE не ждёт ни row lock public.objects, ни advisory от интеграции.
      editing.end(`update public.tenders set status='Завершен' where id=${q(T.b)}; commit;`)
      await editing.ok(); await deleting.ok()
      assert.equal(state(L.b), 'frozen')
      assert.equal(internal(`select (object_id is null)::text from public.tenders where id=${q(T.b)}`), 'true')
      assert.equal(internal(`select object_id from osp_private.estimat_vor_links where id=${q(L.b)}`), O.b)
      assert.equal(internal(`select count(*) from osp_private.estimat_bindings where object_id=${q(O.b)}`), '0')
    } finally { await editing.stop(); await deleting.stop() }
  })

  it('замена источника с тем же contentToken допускает новый готовый выпуск; дедупликация только внутри связи', () => {
    const newLink = id(143), newSource = id(144), newRelease = id(145), newStart = id(146), newBasis = id(147)
    internal([`update osp_private.estimat_vor_links set state='ended',end_reason='replaced',ended_at=now(),ended_by=${q(U.editA)}
      where id=${q(L.a)}`, source(newSource,P.a), link(newLink,S.a,T.a,O.a,P.a,newSource),
      basis(newStart,newLink,'start'), basis(newBasis,newLink,'release'),
      `update osp_private.estimat_vor_links set start_basis_id=${q(newStart)},ack_basis_id=${q(newStart)} where id=${q(newLink)}`,
      release(newRelease,S.a,newLink,3)].join(';'))
    assert.equal(state(L.a), 'ended')
    assert.equal(internal(`select (last_release_id is null)::text from osp_private.estimat_vor_links where id=${q(newLink)}`), 'true')
    invalid(`update osp_private.estimat_vor_links set last_release_id=${q(R.a)} where id=${q(newLink)}`)
    internal(ready(newRelease,newBasis))
    assert.equal(internal(`select count(*) from osp_private.estimat_vor_releases where slot_id=${q(S.a)} and status='ready'
      and content_token=${q(TOKEN)}`), '2')
    internal(release(id(148),S.a,newLink,4))
    invalid(ready(id(148),newBasis), '23505')
    internal(`delete from osp_private.estimat_vor_releases where id=${q(id(148))}`)
    assert.equal(tableCount('estimat_kp_basis'), 1, 'КП остаётся на старом выпуске')
    const newDoc = id(149), cp2 = id(150)
    internal(`insert into public.s3_documents(id,owner_type,owner_id,s3_key,file_name,doc_category,version_group_id)
      values(${q(newDoc)},'tender',${q(T.a)},'tenders/test-new.xlsx','Тест новый.xlsx','vor_statement',${q(S.a)});
      update osp_private.estimat_vor_releases set published_at=now(),published_by=${q(U.admin)},s3_document_id=${q(newDoc)}
        where id=${q(newRelease)};
      insert into public.counterparties(id,name) values(${q(cp2)},'ООО Другая синтетика')`)
    invalid(`update osp_private.estimat_kp_basis set release_id=${q(newRelease)} where release_id=${q(R.a)}`)
    invalid(`update osp_private.estimat_kp_basis set counterparty_id=${q(cp2)} where release_id=${q(R.a)}`)
    invalid(`delete from osp_private.estimat_kp_basis where release_id=${q(R.a)}`)
    assert.equal(internal(`select release_id from osp_private.estimat_kp_basis where counterparty_id=${q(CP)}`), R.a)
    // Новый факт на новом выпуске допустим, физическое удаление его участника — штатный каскад.
    internal(insert('estimat_kp_basis','tender_id,counterparty_id,slot_id,release_id,source,recorded_by',
      `${q(T.a)},${q(cp2)},${q(S.a)},${q(newRelease)},'staff_upload',${q(U.editA)}`))
    assert.equal(tableCount('estimat_kp_basis'), 2)
    internal(`delete from public.counterparties where id=${q(cp2)}`)
    assert.equal(tableCount('estimat_kp_basis'), 1)
  })

  it('аренда и идемпотентность: ключ существует, TTL не меньше суток, ответ и HTTP-код только done, повтор ключа запрещён', () => {
    internal(insert('api_keys', 'id,name,key_prefix,key_hash,scopes', `${q(KEY)},'Тест','fake',${q(SHA)},array['kp']`))
    const claim = (key = KEY, request = REQ, expires = "now()+interval '24 hours'") => insert('integration_requests',
      'api_key_id,idempotency_key,route,request_sha256,claimed_until,correlation_id,expires_at',
      `${q(key)},${q(request)},'vor-links',${q(SHA)},now()+interval '60 seconds',${q(COR)},${expires}`)
    invalid(claim(id(999)), '23503')
    invalid(claim(KEY, REQ, "now()+interval '1 hour'"))
    internal(claim())
    invalid(claim(), '23505')
    invalid(`update osp_private.integration_requests set status='done' where idempotency_key=${q(REQ)}`)
    internal(`update osp_private.integration_requests set status='done',http_status=201,response='{"status":"linked"}',claimed_until=null
      where idempotency_key=${q(REQ)}`)
    assert.equal(internal(`select http_status from osp_private.integration_requests where idempotency_key=${q(REQ)}`), '201')
    invalid(`update osp_private.integration_requests set request_sha256=${q('2'.repeat(64))} where idempotency_key=${q(REQ)}`)
    invalid(`update osp_private.integration_requests set response='{"status":"other"}' where idempotency_key=${q(REQ)}`)
    invalid(`update osp_private.integration_requests set status='in_progress',claimed_until=now()+interval '1 minute',
      response=null,http_status=null where idempotency_key=${q(REQ)}`)
    invalid(`delete from osp_private.integration_requests where idempotency_key=${q(REQ)}`)
    const stale = id(171), failed = id(172), expired = id(173), otherKey = id(174), otherReq = id(175)
    // Старая аренда: её можно перехватить; срок хранения ответа считается с завершения, не со старого захвата.
    internal(insert('integration_requests','api_key_id,idempotency_key,route,request_sha256,claimed_until,correlation_id,created_at,expires_at',
      `${q(KEY)},${q(stale)},'vor-links',${q(SHA)},now()-interval '1 day',${q(COR)},now()-interval '2 days',now()-interval '1 day'`))
    internal(`update osp_private.integration_requests set claimed_until=now()+interval '60 seconds' where idempotency_key=${q(stale)}`)
    const completionLower = internal('select clock_timestamp()::text')
    internal(`update osp_private.integration_requests set status='done',http_status=201,response='{"status":"linked"}',claimed_until=null
      where idempotency_key=${q(stale)}`)
    assert.equal(internal(`select (expires_at >= ${q(completionLower)}::timestamptz + interval '24 hours')::text
      from osp_private.integration_requests where idempotency_key=${q(stale)}`), 'true')
    invalid(`delete from osp_private.integration_requests where idempotency_key=${q(stale)}`)
    invalid(`update osp_private.integration_requests set expires_at=expires_at-interval '1 minute' where idempotency_key=${q(stale)}`)
    internal(claim(KEY,failed))
    internal(`delete from osp_private.integration_requests where idempotency_key=${q(failed)}`)
    assert.equal(internal(`select count(*) from osp_private.integration_requests where idempotency_key=${q(failed)}`), '0')
    // Синтетический ответ из прошлого (только фикстура): отключаем сторож на INSERT, иначе он
    // справедливо продлит TTL от настоящего времени; включаем до проверки легальной уборки.
    internal(`alter table osp_private.integration_requests disable trigger estimat_request_guard;
      insert into osp_private.integration_requests(api_key_id,idempotency_key,route,request_sha256,status,http_status,response,correlation_id,created_at,expires_at)
        values(${q(KEY)},${q(expired)},'vor-links',${q(SHA)},'done',201,'{}',${q(COR)},now()-interval '2 days',now()-interval '1 day');
      alter table osp_private.integration_requests enable trigger estimat_request_guard;
      delete from osp_private.integration_requests where idempotency_key=${q(expired)}`)
    assert.equal(internal(`select count(*) from osp_private.integration_requests where idempotency_key=${q(expired)}`), '0')
    // Физическое удаление ключа (не API отзыва) сохраняет прежнее поведение его FK.
    internal(insert('api_keys', 'id,name,key_prefix,key_hash,scopes', `${q(otherKey)},'Ключ 2','fake2',${q('4'.repeat(64))},array['kp']`))
    internal(claim(otherKey,otherReq))
    internal(`update osp_private.integration_requests set status='done',http_status=201,response='{}',claimed_until=null where idempotency_key=${q(otherReq)};
      delete from osp_private.api_keys where id=${q(otherKey)}`)
    assert.equal(internal(`select count(*) from osp_private.integration_requests where idempotency_key=${q(otherReq)}`), '0')
  })

  it('с данными повтор сохраняет всё, откат останавливается без потерь; физическое удаление тендера — как в Э1', () => {
    const before = tables.map(tableCount)
    assert.ok(before.every(n => n > 0))
    for (const t of tables) assert.equal(as(U.admin, 'select count(*) from osp_private.' + t), '0', t)
    apply(); checkOk()
    assert.deepEqual(tables.map(tableCount), before)
    assert.match(bad(read(rollback), 'P0001', { owner: true, raw: true }), /Откат живых ВОР остановлен/)
    assert.deepEqual(tables.map(tableCount), before)
    invalid(`delete from osp_private.estimat_vor_links where id=${q(L.a)}`)
    invalid(`delete from osp_private.tender_vor_slots where id=${q(S.a)}`)
    // Удаляем только основной тендер; связь, базисы, выпуск и КП с него каскадом, как версии вкладки.
    must(`delete from public.tenders where id=${q(T.mat)}; delete from public.tenders where id=${q(T.a)}`, { internal: true })
    assert.equal(internal(`select count(*) from osp_private.estimat_vor_links where id=${q(L.a)}`), '0')
    assert.equal(tableCount('estimat_vor_releases'), 0)
    assert.equal(tableCount('estimat_kp_basis'), 0)
    assert.equal(must(`select count(*) from public.tender_estimate_versions where tender_id=${q(T.a)}`), '0')
    assert.equal(must(`select count(*) from public.tender_counterparty_proposals where tender_id=${q(T.a)}`), '0')
    assert.equal(state(L.b), 'frozen')
    assert.equal(tableCount('estimat_live_sources'), 1, 'остался только источник сохранившейся истории')
  })
  it('обе очередности Э1/Э4 сохраняют старый состав и КП; обратная — без новой истории выдерживает откат', () => {
    database = 'e4_reverse'
    try {
      checkOk()
      assert.equal(must(`select count(*) from public.tender_estimate_versions where tender_id=${q(T.a)}`), '1')
      assert.match(oldDigest(), /Монтаж/)
      rb(); assert.match(internal(read(check)), /^FAIL/m)
      assert.match(oldDigest(), /Монтаж/)
      apply(); checkOk()
    } finally { database = 'postgres' }
  })
  it('оба порядка включают Э2 после объединения веток', { skip: !e2Present && 'миграция Э2 ещё в отдельной ветке; проверить при интеграции' }, () => {
    for (const dbName of ['postgres', 'e4_reverse']) assert.equal(must("select (to_regprocedure('public.tender_estimate_archive_guard()') is not null)::text", { dbName }), 'true')
  })
})
