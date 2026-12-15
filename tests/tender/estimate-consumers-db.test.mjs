// Э2: обе линии SQL на временном слепке схемы прода (без реальных данных).
// Яндекс: актуальная формула реестра 20270301, закрытая схема и обёртки RLS
// с ролью из токена; как в Э1, это не замена migrate.sh на проверенной копии прода.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, skipReason, startSnapshot, psqlAt, appliedAfter } from '../db/lib/stand.mjs'
import { candidateMigrations } from '../db/lib/rights.mjs'

const E1 = '20270317_tender_estimate_versions'
const E2 = '20270318_tender_estimate_consumers'
const supa = n => path.join(ROOT, 'supabase/migrations', n + '.sql')
const ya = n => path.join(ROOT, 'migration/yandex', n + '.sql')
const rollback = path.join(ROOT, 'migration/rollback', E2 + '_rollback.sql')
const backupCheck = path.join(ROOT, 'migration/backup/checks', E2 + '.sql')
const server = path.join(ROOT, 'server/osp-api')
const skip = skipReason()
const id = (n) => '00000000-0000-4000-8000-00000000' + n
const STAFF = id('ab01'), VENDOR = id('ab02'), STRANGER = id('ab03')
const CP = id('ac01'), CP2 = id('ac02')
const OBJ = id('ad01'), T = id('ae01'), DONE = id('ae02'), MAT = id('ae03')
const OLD_WORK = id('af01'), OLD_WORK2 = id('af02'), OLD_MAT = id('af03')
const OLD_FILE = id('af11'), NEW_FILE = id('af12')
const claims = (uid, role = 'authenticated') => JSON.stringify({ role, ...(uid ? { sub: uid } : {}) })
const payload = [
  { row_number: 1, code: 'Р', cost_name: 'Монтаж трубы', unit: 'м', work_volume: 7 },
  { row_number: 2, code: 'мат.', cost_name: 'Труба', unit: 'м', material_consumption: 12 },
]
const values = JSON.stringify(payload).replace(/'/g, "''")
const replace = version => `select public.tender_estimate_replace('${T}', 'ОВ', '${values}'::jsonb, '${version}')`
const seed = `
  insert into public.counterparties (id, name) values ('${CP}', 'ООО КП Версии'), ('${CP2}', 'ООО Чужая');
  insert into public.user_roles (user_id, role, is_approved, is_blocked, full_name, counterparty_id) values
    ('${STAFF}', 'admin', true, false, 'Сотрудников С. С.', null),
    ('${VENDOR}', 'contractor', true, false, 'Подрядов П. П.', '${CP}'),
    ('${STRANGER}', 'contractor', true, false, 'Чужой Ч. Ч.', '${CP2}');
  insert into public.objects (id, name, address, status) values ('${OBJ}', 'Объект Э2', 'Москва', 'main_construction');
  insert into public.tenders (id, work_description, object_id, status) values
    ('${T}', 'ОВ', '${OBJ}', 'Идет тендерная процедура'), ('${DONE}', 'Кровля', '${OBJ}', 'Завершен');
  insert into public.tenders (id, work_description, object_id, status, tender_type, parent_tender_id)
    values ('${MAT}', 'Материалы ОВ', '${OBJ}', 'В работе', 'materials', '${T}');
  insert into public.tender_counterparties (tender_id, counterparty_id, status) values
    ('${T}', '${CP}', 'proposal_provided');
  insert into public.tender_estimate_items (id, tender_id, estimate_name, row_number, code, cost_name, unit, work_volume, material_consumption, created_at) values
    ('${OLD_WORK}', '${T}', 'ОВ', 1, 'Р', 'Монтаж трубы', 'м', 100, null, '2026-11-01 10:00+03'),
    ('${OLD_WORK2}', '${T}', 'ОВ', 3, 'Р', 'Монтаж трубы', 'м', 30, null, '2026-11-01 10:00+03'),
    ('${OLD_MAT}', '${T}', 'ОВ', 2, 'мат.', 'Труба', 'м', null, 150, '2026-11-01 10:00+03');
  insert into public.tender_counterparty_proposals (id, tender_id, counterparty_id, estimate_item_id, unit_price_works,
    unit_price_materials, total_works, total_materials, total_cost, proposal_date, created_at) values
    ('${id('ba01')}', '${T}', '${CP}', '${OLD_WORK}', 10, 0, 1000, 0, 1000, '2026-11-02', '2026-11-02 10:00+03'),
    ('${id('ba02')}', '${T}', '${CP}', '${OLD_WORK2}', 11, 0, 330, 0, 330, '2026-11-02', '2026-11-02 10:00+03'),
    ('${id('ba03')}', '${T}', '${CP}', '${OLD_MAT}', 0, 5, 0, 750, 750, '2026-11-02', '2026-11-02 10:00+03');
  insert into public.tender_bid_rates (tender_id, counterparty_id, kind, item_key, unit_key, name, unit, volume, price, total)
    values ('${DONE}', '${CP}', 'material', 'труба', 'м', 'Труба', 'м', 10, 8, 80);
  insert into public.kp_manual_rates (item_type, item_name, unit, price, counterparty_id, object_id)
    values ('work', 'Монтаж трубы', 'м', 30, '${CP}', '${OBJ}');
`

describe('Э2: SQL определения и неизменные права шлюза', () => {
  it('обе линии: реестр по версиям, без расширения шлюза; одна и та же защита КП', () => {
    const a = fs.readFileSync(supa(E2), 'utf8'), b = fs.readFileSync(ya(E2), 'utf8')
    const body = (s, name) => s.match(new RegExp('CREATE OR REPLACE FUNCTION public\\.' + name + '\\([\\s\\S]*?AS \\$\\$([\\s\\S]*?)\\$\\$;'))[1]
    for (const name of ['tender_proposal_current_guard', 'tender_estimate_archive_guard', 'contractor_kp_item_open', 'kp_rates_lookup']) {
      assert.equal(body(a, name), body(b, name), name)
    }
    for (const text of [a, b]) {
      assert.match(text, /JOIN public.tender_estimate_versions v ON v.id = ei.version_id/)
      assert.match(text, /SELECT DISTINCT ON \([\s\S]*?estimate_version_id\)/)
      assert.match(text, /AND i.superseded_at IS NULL FOR KEY SHARE/)
    }
    assert.deepEqual([...b.matchAll(/^-- osp:allow (.+)$/gm)].map(m => m[1]), ['rpc tender_proposal_replace authenticated', 'rpc kp_rates_lookup authenticated'])
    const allow = JSON.parse(fs.readFileSync(path.join(server, 'src/data/allow-contractor.json'), 'utf8'))
    assert.equal(allow.tables.tender_estimate_versions, undefined)
    assert.equal(allow.rpc.tender_proposal_current_guard, undefined)
    assert.equal(allow.rpc.tender_proposal_replace, undefined)
    const staff = JSON.parse(fs.readFileSync(path.join(server, 'src/data/allow.json'), 'utf8'))
    const sections = JSON.parse(fs.readFileSync(path.join(server, 'src/data/db-sections.json'), 'utf8'))
    assert.deepEqual(staff.rpc.tender_proposal_replace, ['authenticated'])
    assert.deepEqual(sections.rpc.tender_proposal_replace.call, [{ any: [['tenders', 'edit']] }])
    for (const text of [a, b]) assert.equal((text.match(/hashtextextended\('tender_estimate_scope:/g) || []).length, 2)
    assert.match(b, /AND b.source <> 'supply'/)
    assert.match(b, /rq.status = 'rejected'/)
    assert.match(b, /c.registered_via IS DISTINCT FROM 'self'/)
  })
})

for (const y of [false, true]) describe(`Э2: ${y ? 'Яндекс, заготовка RLS/реестра' : 'Supabase'}`, { skip, timeout: 1800000 }, () => {
  let db
  let oldVersion, currentVersion, currentWork, currentMat, currentGroup
  const mv = `${y ? 'osp_private' : 'public'}.kp_rates_registry_mv`
  const sql = text => psqlAt(db.port, text)
  const asText = (uid, text, role = 'authenticated') => `begin; set local application_name = 'osp-api';
    set local "request.jwt.claims" = '${claims(uid, role)}'; set local role ${y ? 'e2_probe' : role}; ${text}; commit;`
  const as = (uid, text, role) => sql(asText(uid, text, role))
  const applyFile = f => psqlAt(db.port, null, { file: f })
  const apply = () => y
    ? sql(`begin; set local application_name = 'osp:internal'; ${fs.readFileSync(ya(E2), 'utf8')}; commit;`)
    : applyFile(supa(E2))
  const rollBack = () => sql((y ? "SET application_name = 'osp:internal'; " : '') + fs.readFileSync(rollback, 'utf8'))
  const check = () => applyFile(y ? ya(E2 + '.check') : backupCheck)
  const count = (t, where = 'true') => sql(`select count(*) from public.${t} where ${where}`)
  const priceRow = (uid, item, kind) => as(uid, `insert into public.tender_counterparty_proposals
    (tender_id, counterparty_id, estimate_item_id, unit_price_works, unit_price_materials, total_works, total_materials, total_cost, proposal_date)
    values ('${T}', '${CP}', '${item}', ${kind === 'work' ? '20, 0, 140, 0, 140' : '0, 25, 0, 300, 300'}, '2026-12-11')`)

  before(() => {
    db = startSnapshot()
    for (const m of [...appliedAfter(), ...candidateMigrations()]) {
      applyFile(path.join(ROOT, m.includes('/') ? m : 'supabase/migrations/' + m))
    }
    if (y) {
      // Действующие функции реестра Яндекса, построенные вокруг того же слепка.
      sql(`
        create schema if not exists osp_private;
        create schema if not exists osp_meta;
        create table osp_meta.policy_roles (schema_name text, table_name text, policy_name text, roles text[],
          primary key(schema_name, table_name, policy_name));
        create function osp_private.bypass() returns boolean language sql stable as
          $$ select coalesce(current_setting('application_name',true),'')='osp:internal' or coalesce(auth.role(),'')='service_role' $$;
        create function osp_private.role_in(variadic p_roles text[]) returns boolean language sql stable as
          $$ select coalesce(nullif(auth.role(),''),'anon')=any(p_roles) $$;
        alter materialized view public.kp_rates_registry_mv set schema osp_private;
        alter table public.counterparties add column if not exists registered_via text;
        create role e2_probe nologin in role authenticated;
        grant usage on schema public, auth, osp_private to e2_probe;
      `)
      const scopeSql=fs.readFileSync(ya('20270120_object_scope_files'),'utf8')
      const scopeStart=scopeSql.indexOf('CREATE OR REPLACE FUNCTION public.osp_object_scope()')
      sql("ALTER TABLE public.roles ADD COLUMN IF NOT EXISTS object_scoped boolean NOT NULL DEFAULT false; "+scopeSql.slice(scopeStart,scopeSql.indexOf('$$;',scopeStart)+3))
      const manual = fs.readFileSync(ya('20261122_kp_registry_manual_sources'), 'utf8')
      const a = manual.indexOf('CREATE OR REPLACE FUNCTION osp_private.view_kp_manual_rates()')
      sql(manual.slice(a, manual.indexOf('$$;', a) + 3))
      // Условия чтения/записи кабинета под одну учётку.
      applyFile(ya('20261201_contractor_access'))
      // Формула реестра к моменту Э2 — после 20270301, не прежняя Supabase.
      const registry = fs.readFileSync(ya('20270301_bid_site_pricing'), 'utf8')
      const from = registry.indexOf('DROP MATERIALIZED VIEW IF EXISTS')
      const end = registry.indexOf('-- ── 6. Список шлюза', from)
      // Загрузчик Яндекса уже отвязал эти два фильтра от MV (функции по имени).
      // В слепке Supabase они всё ещё зависят непосредственно от прежнего MV.
      const filters = registry.indexOf('CREATE OR REPLACE FUNCTION osp_private.view_kp_rates_registry_filter_counterparties()', from)
      sql(registry.slice(filters, end))
      sql(`create or replace view public.kp_rates_registry_filter_counterparties as
              select * from osp_private.view_kp_rates_registry_filter_counterparties();
           create or replace view public.kp_rates_registry_filter_objects as
              select object_id, object_name::varchar(255) from osp_private.view_kp_rates_registry_filter_objects();`)
      sql(registry.slice(from, end))
    }
    sql(seed)
    assert.match(check(), /^FAIL /m, 'до миграции проверка сообщает FAIL')
    assert.throws(() => apply(), /Сначала примените миграции версий ВОР/)
    applyFile(y ? ya(E1) : supa(E1))
    if (y) sql('grant select, insert, update, delete on public.tender_estimate_versions to e2_probe')
    oldVersion = sql(`select version_id from public.tender_estimate_items where id = '${OLD_WORK}'`)
    apply()
  })
  after(() => db?.stop())

  it('проверка и безопасный повтор; откат до появления истории и новое применение', () => {
    assert.doesNotMatch(check(), /^FAIL /m)
    const n = count('tender_counterparty_proposals')
    apply()
    assert.doesNotMatch(check(), /^FAIL /m)
    if (y) assert.throws(() => applyFile(rollback), /служебная отметка osp:internal/)
    rollBack()
    assert.match(check(), /^FAIL /m)
    assert.equal(count('tender_counterparty_proposals'), n)
    apply()
    assert.doesNotMatch(check(), /^FAIL /m)
  })

  it('Э2: scoped редактор меняет только свой ВОР и КП, чужой состав и КП не затрагиваются',()=>{
    const scoped=id('ab04'),unbound=id('ab05'),objectB=id('ad02'),a=id('ae04'),b=id('ae05'),role='e2_staff_scope'
    sql(`insert into public.roles(key,label,is_system) values ('${role}','Проверка охвата',false);
      insert into public.role_permissions(role,section,can_view,can_edit) values ('${role}','tenders',true,true);
      insert into public.user_roles(user_id,role,is_approved,is_blocked,full_name,object_ids) values
        ('${scoped}','${role}',true,false,'Редактор A',array['${OBJ}']::uuid[]),
        ('${unbound}','${role}',true,false,'Без привязки','{}'::uuid[]);
      update public.user_roles set object_ids=array['${OBJ}']::uuid[] where user_id='${STAFF}';
      insert into public.objects(id,name,address,status) values ('${objectB}','Объект B','Москва','main_construction');
      insert into public.tenders(id,work_description,object_id,status) values
        ('${a}','A','${OBJ}','Идет тендерная процедура'),('${b}','B','${objectB}','Идет тендерная процедура');
      insert into public.tender_counterparties(tender_id,counterparty_id,status) values
        ('${a}','${CP}','request_sent'),('${b}','${CP}','request_sent')`)
    const w=(uid,t,name,expected=null)=>JSON.parse(as(uid,`select public.tender_estimate_replace('${t}','${name}','${values}'::jsonb,${expected?"'"+expected+"'":'null'})`)).version_id
    const items=version=>JSON.parse(sql(`select json_agg(id order by row_number) from public.tender_estimate_items where version_id='${version}'`))
    const kp=(uid,t,version,list,clear=false)=>as(uid,`select public.tender_proposal_replace('${t}','${CP}','ВОР',array['${version}']::uuid[],'${JSON.stringify(list)}'::jsonb,${clear?'null':"'2026-12-11'"},${clear})`)
    const proposals=t=>sql(`select json_agg(p order by id) from public.tender_counterparty_proposals p where tender_id='${t}'`)
    try{
      const av=w(scoped,a,'ВОР'),bv=w(STAFF,b,'ВОР')
      const list=v=>items(v).map(i=>({i,m:3,w:4}))
      kp(scoped,a,av,list(av));kp(STAFF,b,bv,list(bv))
      const before=proposals(b),bItems=items(bv)
      assert.throws(()=>w(scoped,b,'ВОР',bv),/нет доступа к объекту тендера/)
      assert.throws(()=>w(scoped,b,'Новая ВОР'),/нет доступа к объекту тендера/)
      assert.throws(()=>kp(scoped,b,bv,list(bv)),/Нет права загрузки КП на объект тендера/)
      assert.throws(()=>kp(scoped,b,bv,[],true),/Нет права загрузки КП на объект тендера/)
      assert.equal(proposals(b),before);assert.deepEqual(items(bv),bItems)
      assert.equal(count('tender_estimate_versions',`tender_id='${b}'`),'1')
      assert.ok(w(unbound,b,'Без привязки'))
      assert.match(kp(unbound,b,bv,list(bv)),/^[0-9a-f-]{36}$/)
      assert.match(kp(STAFF,b,bv,list(bv)),/^[0-9a-f-]{36}$/,'admin с назначением A может менять B')
    }finally{
      sql(`update public.user_roles set object_ids='{}'::uuid[] where user_id='${STAFF}';
        delete from public.tenders where id in ('${a}','${b}');delete from public.objects where id='${objectB}';
        delete from public.user_roles where user_id in ('${scoped}','${unbound}');
        delete from public.role_permissions where role='${role}';delete from public.roles where key='${role}'`)
    }
  })

  it('замена сохраняет прежнее КП, новое на текущих строках; клиенты не складывают объёмы', () => {
    // Две загрузки КП в пределах одной минуты при смене версии. Файл прежней
    // загрузки отстоит чуть дальше по времени: без границы версии был бы выбран новый.
    sql(`update public.tender_counterparty_proposals set created_at = clock_timestamp() where tender_id = '${T}';
      insert into public.s3_documents (id, owner_type, owner_id, s3_key, file_name)
        values ('${OLD_FILE}', 'tender', '${T}', 'test/old.xlsx', 'КП прежнее.xlsx');
      insert into public.tender_proposal_files (tender_id, counterparty_id, s3_document_id, file_kind, proposal_group_id, created_at)
        values ('${T}', '${CP}', '${OLD_FILE}', 'commercial_proposal', gen_random_uuid(), clock_timestamp() - interval '30 sec');`)
    const res = JSON.parse(as(STAFF, replace(oldVersion)))
    assert.equal(res.seq, 2)
    assert.equal(res.previous_kept, true)
    currentVersion = res.version_id
    currentWork = sql(`select id from public.tender_estimate_items where version_id = '${currentVersion}' and code = 'Р'`)
    currentMat = sql(`select id from public.tender_estimate_items where version_id = '${currentVersion}' and code = 'мат.'`)
    priceRow(STAFF, currentWork, 'work')
    priceRow(STAFF, currentMat, 'material')
    sql(`insert into public.s3_documents (id, owner_type, owner_id, s3_key, file_name)
        values ('${NEW_FILE}', 'tender', '${T}', 'test/new.xlsx', 'КП текущее.xlsx');
      insert into public.tender_proposal_files (tender_id, counterparty_id, s3_document_id, file_kind, proposal_group_id, created_at)
        values ('${T}', '${CP}', '${NEW_FILE}', 'commercial_proposal', gen_random_uuid(), clock_timestamp());`)
    assert.equal(count('tender_counterparty_proposals'), '5')
    assert.equal(as(STAFF, `select sum(work_volume) from public.tender_estimate_items where tender_id = '${T}' and superseded_at is null`), '7.0000')
    assert.equal(as(STAFF, `select sum(work_volume) from public.tender_estimate_items where version_id = '${oldVersion}'`), '130.0000')
    // RPC сравнения продолжает отдавать настоящие КП всех версий.
    assert.equal(as(STAFF, `select json_array_length((public.tender_compare_proposals('${T}')::json)->'rows')`), '5')
  })

  it('кабинет подрядчика: текущие строки и только свои КП на них, версий и чужих строк нет', () => {
    assert.equal(as(VENDOR, `select count(*) from public.tender_estimate_items where tender_id = '${T}'`), '2')
    assert.equal(as(STRANGER, `select count(*) from public.tender_estimate_items where tender_id = '${T}'`), '0')
    assert.equal(as(VENDOR, `select count(*) from public.tender_estimate_versions`), '0')
    assert.equal(as(VENDOR, `select count(*) from public.tender_counterparty_proposals where tender_id = '${T}'`), '2')
    assert.equal(as(VENDOR, `select public.contractor_kp_item_open('${T}', '${OLD_WORK}')`), 'f')
    assert.equal(as(VENDOR, `select public.contractor_kp_item_open('${T}', '${currentWork}')`), 't')
    assert.equal(as(VENDOR, `delete from public.tender_counterparty_proposals where estimate_item_id = '${OLD_WORK}' returning id`), '')
    assert.throws(() => priceRow(VENDOR, OLD_WORK, 'work'), /текущему ВОР|row-level security/)
  })

  it('старая вкладка сотрудника не может добавить, изменить или удалить историческое КП', () => {
    assert.throws(() => priceRow(STAFF, OLD_WORK, 'work'), /текущему ВОР/)
    assert.throws(() => as(STAFF, `update public.tender_counterparty_proposals set total_cost = 1 where estimate_item_id = '${OLD_WORK}'`), /прежней версии/)
    assert.throws(() => as(STAFF, `delete from public.tender_counterparty_proposals where tender_id = '${T}' and counterparty_id = '${CP}'`), /прежней версии/)
    assert.equal(count('tender_counterparty_proposals'), '5', 'bulk delete целиком отменён')
    assert.equal(sql(`select total_cost from public.tender_counterparty_proposals where estimate_item_id = '${OLD_WORK}'`), '1000.00')
  })

  it('сотрудник не может править состав сохранённой версии ВОР', () => {
    for (const change of ["work_volume = 1", "unit = 'кг'", "cost_name = 'Другая работа'"]) {
      assert.throws(() => as(STAFF, `update public.tender_estimate_items set ${change} where id = '${OLD_WORK}'`), /прежней версии ВОР/)
    }
    assert.equal(sql(`select work_volume from public.tender_estimate_items where id = '${OLD_WORK}'`), '100.0000')
  })

  it('реестр: две реальные версии КП, дедуп только внутри версии, цена сайта и ручная отдельно; lookup тоже с версией', () => {
    sql(`refresh materialized view concurrently ${mv}`)
    assert.doesNotMatch(check(), /^FAIL /m)
    const got = JSON.parse(as(STAFF, `select coalesce(json_agg(r order by estimate_version_seq, item_type), '[]') from public.kp_rates_registry r
      where tender_id = '${T}'`))
    assert.equal(got.length, 4)
    assert.deepEqual(got.map(r => [r.estimate_version_seq, r.item_type, Number(r.price), !!r.estimate_version_superseded_at]),
      [[1, 'material', 5, true], [1, 'work', 10, true], [2, 'material', 25, false], [2, 'work', 20, false]])
    assert.equal(new Set(got.map(r => r.id)).size, 4)
    assert.deepEqual([...new Set(got.map(r => r.estimate_version_id))], [oldVersion, currentVersion])
    assert.ok(got.every(r => r.estimate_name === 'ОВ' && r.estimate_version_created_at))
    assert.deepEqual(got.map(r => r.source_doc_id), [OLD_FILE, OLD_FILE, NEW_FILE, NEW_FILE],
      'эвристика файла не подменяет источник файлом другой версии')
    assert.equal(as(STAFF, `select count(*) from public.kp_rates_registry where source_kind in ('site','manual') and estimate_version_id is null`), '2')
    assert.equal(as(VENDOR, `select count(*) from public.kp_rates_registry where tender_id = '${T}'`), '0')
    const lookup = JSON.parse(as(STAFF, `select json_agg(r order by estimate_version_seq) from public.kp_rates_lookup(array['Монтаж трубы'], 'work') r
      where tender_id = '${T}'`))
    assert.deepEqual(lookup.map(r => r.estimate_version_seq), [1, 2])
    assert.equal(as(VENDOR, `select count(*) from public.kp_rates_lookup(array['Монтаж трубы'], 'work')`), '0')
  })

  it('снабжение читает только актуальную потребность и подпись текущего ВОР (реальный SQL службы)', {
    skip: !fs.existsSync(path.join(server, 'node_modules/pg')) && 'нет зависимостей osp-api',
  }, async () => {
    const { createDb } = await import(path.join(server, 'src/lib/db.js'))
    const { createSupplyImport } = await import(path.join(server, 'src/lib/supplyImport.js'))
    const pg = createDb({ url: `postgres://postgres@127.0.0.1:${db.port}/postgres`, max: 2 })
    try {
      const job = createSupplyImport({ db: pg, s3: { send() { throw new Error('В этом тесте нет файлов') } },
        bucket: 'test', log: { info() {}, warn() {} } })
      await job.runOnce()
      const positions = JSON.parse(sql(`select positions from public.tender_supply_sources where tender_id = '${T}' and estimate_name = 'ОВ'`))
      assert.deepEqual(positions.map(r => [r.name, Number(r.volume)]), [['Труба', 12]])
      const state = JSON.parse(sql(`select row_to_json(s) from public.tender_supply_import_state s where tender_id = '${T}'`))
      assert.equal(state.positions_count, 1)
      assert.match(state.tab_sig, /ОВ=vor2:2:/, state.tab_sig)
      const fileB = id('aeff')
      sql(`update public.tender_supply_sources set source_version = 'vor2:1:old',
        positions = '[{"name":"Труба","unit":"м","volume":90}]' where tender_id = '${T}' and estimate_name = 'ОВ';
        insert into public.tender_vor_supply_rates (tender_id, estimate_name, material_name, unit, supply_price)
          values ('${T}', 'ОВ', 'Труба', 'м', 100);
        insert into public.s3_documents (id, owner_type, owner_id, s3_key, file_name, doc_category)
          values ('${fileB}', 'tender', '${T}', 'test/b.xlsx', 'B.xlsx', 'vor');
        insert into public.tender_supply_sources (tender_id, estimate_name, source, s3_document_id, file_name, source_version, positions)
          select '${T}', 'B', 'vor_file', d.id, d.file_name, 'file:' || d.id || ':' || (to_json(d.created_at) #>> '{}'),
            '[{"name":"Кран","unit":"шт","volume":5}]' from public.s3_documents d where d.id = '${fileB}'`)
      await job.runOnce()
      assert.equal(sql(`select positions->0->>'volume' from public.tender_supply_sources where tender_id = '${T}' and estimate_name = 'ОВ'`), '12')
      assert.equal(sql(`select supply_price from public.tender_vor_supply_rates where tender_id = '${T}' and estimate_name = 'ОВ'`), '100.00')
      assert.equal(sql(`select positions->0->>'volume' from public.tender_supply_sources where tender_id = '${T}' and estimate_name = 'B'`), '5')
      sql(`delete from public.tender_supply_sources where tender_id = '${T}' and estimate_name = 'B';
        delete from public.s3_documents where id = '${fileB}'`)

    } finally {
      await pg.close()
    }
  })

  it('атомарная замена КП: отказ на весь состав до DELETE, staff и прежние права подрядчика', () => {
    const list = [{ i: currentWork, m: 0, w: 20 }, { i: currentMat, m: 25, w: 0 }]
    const rpc = (versions, input, { doc = "'ОВ'", cp = CP, date = "'2026-12-11'", clear = false } = {}) =>
      `select public.tender_proposal_replace('${T}', '${cp}', ${doc}, array[${versions.map(v => "'" + v + "'").join(',')}]::uuid[], '${JSON.stringify(input)}'::jsonb, ${date}, ${clear})`
    const before = sql(`select json_agg(p order by id) from public.tender_counterparty_proposals p where tender_id = '${T}'`)
    assert.throws(() => as(STAFF, rpc([oldVersion], list)), /ВОР уже изменили/)
    assert.throws(() => as(STAFF, rpc([currentVersion], [list[0], { ...list[1], i: OLD_MAT }])), /не из выбранной/)
    assert.throws(() => as(STAFF, rpc([currentVersion], [list[0], list[0]])), /повторяются/)
    assert.throws(() => as(STAFF, rpc([currentVersion], [...list.slice(0, 1), { ...list[1], m: 1e15 }])), /numeric field overflow/)
    assert.throws(() => as(STRANGER, rpc([currentVersion], list, { doc: 'null', date: 'null' })), /Нет права/)
    assert.equal(sql(`select json_agg(p order by id) from public.tender_counterparty_proposals p where tender_id = '${T}'`), before)
    const nextDoc = JSON.parse(as(STAFF, `select public.tender_estimate_replace('${T}', 'ВОР 2', '${values}'::jsonb, null)`)).version_id
    const bRows = JSON.parse(sql(`select json_agg(id order by row_number) from public.tender_estimate_items where version_id = '${nextDoc}'`))
    priceRow(STAFF, bRows[0], 'work')
    const beforeB = sql(`select json_agg(p order by id) from public.tender_counterparty_proposals p where tender_id = '${T}'`)
    if (y) {
      assert.throws(() => as(VENDOR, rpc([currentVersion, nextDoc], list, { doc: 'null', date: 'null' })), /Нет права/)
    } else {
      assert.throws(() => as(VENDOR, rpc([currentVersion], list, { doc: 'null', date: 'null' })), /ВОР уже изменили/)
      assert.throws(() => as(VENDOR, rpc([currentVersion, nextDoc], list, { doc: 'null', cp: CP2, date: 'null' })), /Нет права/)
      assert.throws(() => as(VENDOR, rpc([currentVersion, nextDoc], list, { doc: 'null', date: 'null' })), /не все позиции/)
    }
    assert.throws(() => as(VENDOR, rpc([currentVersion, nextDoc], [], { doc: 'null', date: 'null', clear: true })), /Нет права/)
    assert.equal(sql(`select json_agg(p order by id) from public.tender_counterparty_proposals p where tender_id = '${T}'`), beforeB,
      'частичная загрузка не стирает КП B')
    if (!y) assert.match(as(VENDOR, rpc([currentVersion, nextDoc], [...list, ...bRows.map(i => ({ i, m: 0, w: 0 }))],
      { doc: 'null', date: 'null' })), /^[0-9a-f-]{36}$/)
    as(STAFF, rpc([nextDoc], [], { doc: "'ВОР 2'", date: 'null', clear: true }))
    assert.equal(sql(`select status::text from public.tender_counterparties where tender_id = '${T}' and counterparty_id = '${CP}'`), 'proposal_provided')
    as(STAFF, `select public.tender_estimate_replace('${T}', 'ВОР 2', '[]', '${nextDoc}')`)
    currentGroup = as(STAFF, rpc([currentVersion], list))
    assert.match(currentGroup, /^[0-9a-f-]{36}$/)
    const result = JSON.parse(sql(`select json_agg(p order by total_cost) from public.tender_counterparty_proposals p where proposal_group_id = '${currentGroup}'`))
    assert.deepEqual(result.map(p => Number(p.total_cost)), [140, 300])
    assert.equal(count('tender_counterparty_proposals'), '5')
  })

  it('в гонке замены и устаревшей загрузки КП сторож проверяет версию после ожидания замка', {
    skip: !fs.existsSync(path.join(server, 'node_modules/pg')) && 'нет pg',
  }, async () => {
    const { Client } = createRequire(path.join(server, 'package.json'))('pg')
    const con = { host: '127.0.0.1', port: db.port, user: 'postgres', database: 'postgres' }
    const a = new Client(con), b = new Client(con), c = new Client(con), d = new Client(con)
    await Promise.all([a.connect(), b.connect(), c.connect(), d.connect()])
    try {
      const begin = asText(STAFF, '').replace(/;\s*commit;$/, '')
      // asText produces a trailing empty command; set claims/role in each transaction.
      await Promise.all([a.query(begin), b.query(begin), c.query(begin), d.query(begin)])
      await a.query(replace(currentVersion))
      let finished = false
      const pending = b.query(`insert into public.tender_counterparty_proposals (tender_id, counterparty_id, estimate_item_id, unit_price_works)
        values ('${T}', '${CP2}', '${currentWork}', 15)`).then(() => { finished = true; return null }, e => { finished = true; return e })
      let replaced = false
      const atomic = c.query(`select public.tender_proposal_replace('${T}', '${CP}', 'ОВ',
          array['${currentVersion}']::uuid[], '[{"i":"${currentWork}","m":0,"w":50}]', '2026-12-11')`)
        .then(() => { replaced = true; return null }, e => { replaced = true; return e })
      let cleared = false
      const clearing = d.query(`select public.tender_proposal_replace('${T}', '${CP}', null,
        array['${currentVersion}']::uuid[], '[]', null, true)`).then(() => { cleared = true; return null }, e => { cleared = true; return e })
      await new Promise(r => setTimeout(r, 80))
      assert.equal(finished, false, 'запись ждёт замка текущей версии')
      assert.equal(replaced, false, 'атомарная замена ждёт общий замок Э1')
      assert.equal(cleared, false, 'очистка ждёт общий замок Э1')
      await a.query('commit')
      const err = await pending
      assert.equal(err?.code, '40001', err?.message)
      await b.query('rollback')
      assert.equal((await atomic)?.code, '40001')
      await c.query('rollback')
      assert.equal((await clearing)?.code, '40001')
      await d.query('rollback')
      assert.equal(count('tender_counterparty_proposals'), '5')
      assert.equal(count('tender_counterparty_proposals', `proposal_group_id = '${currentGroup}'`), '2')
      // Исходный файл этой загрузки дошёл ПОСЛЕ смены ВОР. Точная группа
      // восстанавливает правильный источник исторического КП.
      const delayed = id('a0ff')
      sql(`insert into public.s3_documents (id, owner_type, owner_id, s3_key, file_name)
          values ('${delayed}', 'tender', '${T}', 'test/late.xlsx', 'КП с точной группой.xlsx');
        insert into public.tender_proposal_files (tender_id, counterparty_id, s3_document_id, file_kind, proposal_group_id, import_source, created_at)
          values ('${T}', '${CP}', '${delayed}', 'commercial_proposal', '${currentGroup}', true, clock_timestamp());
        insert into public.s3_documents (id, owner_type, owner_id, s3_key, file_name)
          values ('${id('a0fe')}', 'tender', '${T}', 'test/variant.xlsx', 'КП вариант.xlsx');
        insert into public.tender_proposal_files (tender_id, counterparty_id, s3_document_id, file_kind, proposal_group_id, created_at)
          values ('${T}', '${CP}', '${id('a0fe')}', 'commercial_proposal', '${currentGroup}', clock_timestamp() - interval '1 minute');
        refresh materialized view concurrently ${mv}`)
      assert.equal(sql(`select count(*) from public.kp_rates_registry_mv where estimate_version_id = '${currentVersion}' and source_doc_id = '${delayed}'`.replace('public.kp_rates_registry_mv', mv)), '2')
      sql(`delete from public.s3_documents where id = '${delayed}'; refresh materialized view concurrently ${mv}`)
      assert.equal(sql(`select count(*) from ${mv} where estimate_version_id = '${currentVersion}' and source_doc_id is null`), '2',
        'удалённый исходник не подменяется оставшимся вариантом группы')

    } finally {
      await Promise.all([a.end(), b.end(), c.end(), d.end()])
    }
  })

  it('явная очистка staff одной транзакцией сбрасывает статус только при отсутствии всех КП', () => {
    const v = sql(`select id from public.tender_estimate_versions where tender_id = '${T}' and superseded_at is null`)
    const w = sql(`select id from public.tender_estimate_items where version_id = '${v}' and code = 'Р'`)
    sql(`insert into public.tender_counterparties (tender_id, counterparty_id, status) values ('${T}', '${CP2}', 'proposal_provided')`)
    as(STAFF, `select public.tender_proposal_replace('${T}', '${CP2}', 'ОВ', array['${v}']::uuid[],
      '[{"i":"${w}","m":0,"w":20}]', '2026-12-11')`)
    as(STAFF, `select public.tender_proposal_replace('${T}', '${CP2}', null, array['${v}']::uuid[], '[]', null, true)`)
    assert.equal(count('tender_counterparty_proposals', `counterparty_id = '${CP2}'`), '0')
    assert.equal(sql(`select status::text from public.tender_counterparties where tender_id = '${T}' and counterparty_id = '${CP2}'`), 'request_sent')
  })

  it('служба: последний ВОР исчез с историческим КП; прежняя подпись уже пуста; цены сохраняются, отказ чтения не очищает', {
    skip: !fs.existsSync(path.join(server, 'node_modules/pg')) && 'нет pg',
  }, async () => {
    const { createDb } = await import(path.join(server, 'src/lib/db.js'))
    const { createSupplyImport } = await import(path.join(server, 'src/lib/supplyImport.js'))
    const pg = createDb({ url: `postgres://postgres@127.0.0.1:${db.port}/postgres`, max: 2 })
    let rejectRead = false
    const backend = {
      read(uid, fn, opts) {
        return pg.read(uid, async tx => fn({
          query: (query, values) => {
            if (rejectRead && /as sig\b/.test(query)) throw new Error('сбой чтения ВОР')
            return tx.query(query, values)
          },
        }), opts)
      },
      write: pg.write,
    }
    try {
      const job = createSupplyImport({ db: backend, s3: { send() { throw new Error('В этом тесте нет файлов') } },
        bucket: 'test', log: { info() {}, warn() {} } })
      await job.runOnce()
      // После гонки выше создана новая текущая версия без КП. Добавим КП к ней.
      const v = sql(`select id from public.tender_estimate_versions where tender_id = '${T}' and superseded_at is null`)
      const w = sql(`select id from public.tender_estimate_items where version_id = '${v}' and code = 'Р'`)
      priceRow(STAFF, w, 'work')
      sql(`insert into public.tender_vor_supply_rates (tender_id, estimate_name, material_name, unit, supply_price)
        select '${T}', 'ОВ', 'Труба', 'м', 100 where not exists (select 1 from public.tender_vor_supply_rates where tender_id = '${T}' and estimate_name = 'ОВ' and material_name = 'Труба')`)
      const previousRows = count('tender_estimate_items', `tender_id = '${T}'`)
      as(STAFF, `select public.tender_estimate_replace('${T}', 'ОВ', '[]', '${v}')`)
      assert.equal(count('tender_estimate_items', `tender_id = '${T}'`), previousRows)
      sql(`update public.tender_supply_import_state set tab_sig = '' where tender_id = '${T}'`)
      rejectRead = true
      await assert.rejects(job.runOnce(), /сбой чтения ВОР/)
      assert.equal(sql(`select positions_count from public.tender_supply_sources where tender_id = '${T}' and estimate_name = 'ОВ'`), '1')
      rejectRead = false
      await job.runOnce()
      assert.equal(sql(`select positions_count from public.tender_supply_sources where tender_id = '${T}' and estimate_name = 'ОВ'`), '0')
      assert.equal(sql(`select supply_price from public.tender_vor_supply_rates where tender_id = '${T}' and estimate_name = 'ОВ'`), '100.00')
      as(STAFF, `select public.tender_estimate_replace('${T}', 'Новый ВОР', '[{"row_number":2,"code":"мат.","cost_name":"Труба","unit":"м","material_consumption":5}]', null)`)
      await job.runOnce()
      assert.equal(sql(`select positions_count from public.tender_supply_sources where tender_id = '${T}' and estimate_name = 'ОВ'`), '0')
      assert.equal(sql(`select positions->0->>'volume' from public.tender_supply_sources where tender_id = '${T}' and estimate_name = 'Новый ВОР'`), '5')
      assert.equal(count('tender_counterparty_proposals'), '6')
    } finally { await pg.close() }
  })

  it('откат при истории запрещён, каскад удаления тендера сохраняет штатное поведение', () => {
    assert.throws(() => rollBack(), /Есть исторические ВОР с КП/)
    assert.ok(Number(count('tender_counterparty_proposals')) >= 5)
    sql(`delete from public.tenders where id = '${MAT}'; delete from public.tenders where id = '${T}'`)
    assert.equal(count('tender_estimate_items', `tender_id = '${T}'`), '0')
    assert.equal(count('tender_counterparty_proposals', `tender_id = '${T}'`), '0')
  })
})
