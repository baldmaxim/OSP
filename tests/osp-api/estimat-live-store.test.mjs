// Э5b: кодек и реальные вызовы store на одноразовом PostgreSQL, одна учётка-владелец без superuser.
// Заготовка auth/прав/объектов из SIGNAL (без его миграции), только нужные столбцы тендера и файла.
// Никакого внешнего API; DTO — утверждённые синтетические образцы ред.4.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { ROOT, OWNER, signalDbSkip, startSignalDb, uuid } from './lib/signal-db.mjs'
import { createEstimatLiveStore, encodeEstimatContent, decodeEstimatContent } from '../../server/osp-api/src/lib/estimatLiveStore.js'
import Fastify from '../../server/osp-api/node_modules/fastify/fastify.js'
import { installAccess } from '../../server/osp-api/src/lib/access.js'
import { createRateLimit } from '../../server/osp-api/src/lib/limits.js'
import { createEstimatRuntime } from '../../server/osp-api/src/lib/estimatRuntime.js'
import { ESTIMAT_LIVE_SCOPES } from '../../server/osp-api/src/lib/estimatCapability.js'
import { registerEstimatLive } from '../../server/osp-api/src/routes/estimatLive.js'
import { buildEstimatBasis } from '../../server/osp-api/src/shared/estimatLiveDiff.js'

const E4 = '20270319_estimat_live_vor'
const E5 = '20270321_estimat_live_read'
const PRICE = '20270322_estimat_price_access'
const ya = name => path.join(ROOT, 'migration', 'yandex', name + '.sql')
const check = ya(E5 + '.check')
const backup = path.join(ROOT, 'migration', 'backup', 'checks', E5 + '.sql')
const rollback = path.join(ROOT, 'migration', 'rollback', E5 + '_rollback.sql')
const priceRollback = path.join(ROOT, 'migration', 'rollback', PRICE + '_rollback.sql')
const priceCheck = ya(PRICE + '.check')
const priceBackup = path.join(ROOT, 'migration', 'backup', 'checks', PRICE + '.sql')
const read = name => fs.readFileSync(name, 'utf8')
const dto = JSON.parse(read(path.join(ROOT, 'integration', 'osp-tender', 'samples', 'content-200-regular.json'))).response.body.data
const clone = data => structuredClone(data)
const digest = data => createHash('sha256').update(data).digest('hex')
const shaToken = ch => 'sha256:' + ch.repeat(64)
const id = n => uuid('live', n)
const q = value => value == null ? 'null' : "'" + String(value).replaceAll("'", "''") + "'"
const who = userId => ({ userId, email: '' })
const iso = n => new Date(n).toISOString()
const code = value => value.replace(/--.*$/gm, '')

describe('Живые ВОР: кодек gzip и статический каркас чтения', () => {
  it('кодек хранит именно data ред.4, проверяет SHA-256 сжатых байтов и круг преобразования', async () => {
    const encoded = await encodeEstimatContent(dto)
    assert.ok(Buffer.isBuffer(encoded.payload))
    assert.equal(encoded.payloadSha256, digest(encoded.payload))
    assert.deepEqual(await decodeEstimatContent(encoded.payload, encoded.payloadSha256), dto)
    const bad = clone(dto)
    bad.rows[0].materials[0].itemId = id(1)
    await assert.rejects(encodeEstimatContent(bad), { code: 'invalid' })
  })
  it('границы JSON и распаковки, повреждённый checksum/gzip/UTF-8/JSON/DTO: безопасная ошибка без данных', async () => {
    const encoded = await encodeEstimatContent(dto)
    await assert.rejects(encodeEstimatContent(dto, 100), { code: 'too_large' })
    await assert.rejects(decodeEstimatContent(encoded.payload, '0'.repeat(64)), { code: 'cache_corrupt' })
    const huge = gzipSync(Buffer.alloc(8192, 65))
    await assert.rejects(decodeEstimatContent(huge, digest(huge), 128), { code: 'too_large' })
    for (const buf of [Buffer.from('not-gzip'), gzipSync(Buffer.from([255,254])), gzipSync('{raw secret'), gzipSync('{"rows":[]}')]) {
      await assert.rejects(decodeEstimatContent(buf, digest(buf)), err => err.code === 'cache_corrupt' && !err.message.includes('raw secret'))
    }
    const overCompressed = Buffer.alloc(65538)
    await assert.rejects(decodeEstimatContent(overCompressed, digest(overCompressed), 1), { code: 'too_large' })
  })
  it('миграция только Яндекс, закрытая схема, bytea отдельно от JSON, проверки одинаковы, откат не удаляет данные', () => {
    const sql = read(ya(E5))
    assert.doesNotMatch(code(sql), /^\s*(begin|commit|rollback)\s*;|^\s*\\/im)
    assert.doesNotMatch(sql, /^--\s*osp:allow\b/m)
    assert.doesNotMatch(code(sql), /CREATE (TABLE|FUNCTION public\.|VIEW public\.)/i)
    assert.equal((sql.match(/WITH \(security_invoker = true\)/g) ?? []).length, 2)
    assert.match(sql, /RETURNS TABLE\(meta jsonb, payload bytea, payload_sha256 text, payload_price_token text, payload_length integer\)/)
    assert.match(sql, /CASE WHEN octet_length\(x.payload\) <= p_max_payload THEN x.payload ELSE NULL END/)
    assert.equal(read(check), read(backup))
    assert.doesNotMatch(code(read(rollback)), /DROP TABLE|DELETE FROM|CASCADE|TRUNCATE/i)
    for (const n of ['allow.json','db-sections.json','allow-contractor.json','allow-self-contractor.json']) {
      assert.doesNotMatch(read(path.join(ROOT,'server','osp-api','src','data',n)), /estimat_live_(current_links|link_meta|read_|refresh_|tender_context|flag_corrupt)/)
    }
  })
  it('каждая запись требует валидное время начала проверки — без подстановки времени ответа', async () => {
    const store=createEstimatLiveStore({db:{},isReadOnly:()=>false})
    const target={sourceVorId:dto.vorId,projectId:dto.projectId,estimateId:dto.estimateId,etag:'"snapshot"',hasPayload:true}
    for (const checkedAt of [undefined,null,new Date(NaN),true,'не дата']) {
      const opts={checkedAt,intervalSec:60}
      for (const call of [
        ()=>store.writeContent({},dto,opts),()=>store.saveContent(target,dto,opts),
        ()=>store.markNotModified(target,opts),()=>store.markFailure(target,{...opts,status:'error',errorCode:'timeout'}),
      ]) await assert.rejects(call(),{code:'invalid'})
    }
  })
  it('отмена до начала записи не вызывает ни SQL, ни кодирование снимка', async () => {
    const controller=new AbortController()
    controller.abort()
    const store=createEstimatLiveStore({db:{write:()=>assert.fail('запись после остановки')},isReadOnly:()=>false})
    const target={sourceVorId:dto.vorId,projectId:dto.projectId,estimateId:dto.estimateId,etag:'"snapshot"',hasPayload:true}
    const opts={signal:controller.signal,checkedAt:new Date(),intervalSec:60}
    assert.equal(await store.writeContent({},dto,opts),false)
    assert.equal(await store.saveContent(target,dto,opts),false)
    assert.equal(await store.markNotModified(target,opts),false)
    assert.equal(await store.markFailure(target,{...opts,status:'error',errorCode:'timeout'}),false)
  })
})

const P = { a: dto.projectId, b: id(2) }
const O = { a:id(3), b:id(4) }
const T = { a:id(10), a2:id(11), b:id(12), empty:id(13), materials:id(14) }
const S = { a:id(20), a2:id(21), b:id(22) }
const L = { a:id(30), a2:id(31), b:id(32) }
const V = { a:dto.vorId, b:id(41) }
const B = { a:id(50), a2:id(51), b:id(52), release:id(53), ack:id(54) }
const R = id(60)
const U = { admin:id(70), viewA:id(71), editA:id(72), viewB:id(73), contractor:id(74), blocked:id(75), pending:id(76), unknown:id(77), noScope:id(78) }
const CP=id(79)
const E0 = Date.parse('2027-01-01T00:00:00Z')
const ETAG='W/"снимок"'.replace('снимок','snapshot')
const regular = clone(dto)
const other = { ...clone(dto), projectId:P.b, estimateId:id(80), vorId:V.b, name:'Чужой источник' }
const change = (data, ch) => ({ ...clone(data), name:'Новое имя '+ch, contentToken:shaToken(ch), priceToken:shaToken((parseInt(ch,16)+8).toString(16)) })
const failureStatus = ['error','not_found','selection_unknown','forbidden']
const skip = process.env.ESTIMAT_LIVE_STATIC_ONLY === '1' ? 'только быстрые проверки' : signalDbSkip

describe('Живые ВОР: настоящий store и права владелец/DEFINER', { skip, timeout:900000 }, () => {
  let fixture, db, store
  let time=E0
  let readOnly=false
  const deferred=()=>{ let resolve; const promise=new Promise(r=>{resolve=r}); return {promise,resolve} }
  const setTime = n => { time=n }
  const readSql = (sql,values=[]) => db.read(null, async tx => (await tx.query(sql,values)).rows)
  const writeSql = (sql,values=[]) => db.write(null, async tx => (await tx.query(sql,values)).rows)
  const one = async (sql,values=[]) => (await readSql(sql,values))[0]
  async function waitPollLock() {
    for (let i=0;i<100;i++) {
      const row=await one(`select exists(select 1 from pg_stat_activity
        where pid<>pg_backend_pid() and wait_event_type='Lock'
          and query ilike '%estimat_live_sources%' and query ilike '%for update%') as waiting`)
      if (row.waiting) return
      await new Promise(resolve=>setTimeout(resolve,10))
    }
    assert.fail('опрос не дошёл до ожидаемой блокировки источника')
  }
  const readSource = async v => one(`select source_vor_id as id,status,error_code,etag,checked_at,ok_at,next_due_at,fail_count,
    retry_after_until,content_token,price_token,name,payload,payload_sha256,force_full from osp_private.estimat_live_sources where source_vor_id=$1`,[v])
  const sourceView = v => readSource(v).then(x => x && ({ ...x, payload:x.payload?.toString('hex') }))
  const setStatus = (t,status) => writeSql('update public.tenders set status=$2 where id=$1',[t,status])
  const setDue = (v,n) => writeSql('update osp_private.estimat_live_sources set next_due_at=$2 where source_vor_id=$1',[v,new Date(n)])
  const due = () => store.listDue()
  const target = data => ({ sourceVorId:data.vorId,projectId:data.projectId,estimateId:data.estimateId,etag:ETAG,hasPayload:true,intervalMultiplier:1 })
  const changed = (data,n) => store.saveContent(target(data),data,{etag:ETAG,checkedAt:n,intervalSec:60})
  const flags = (uid,sql) => fixture.asError(uid,sql)
  const assertReject = (promise,error) => assert.rejects(promise,{code:error})
  const binding = (object,project) => fixture.asJson(U.admin,`select osp_private.estimat_binding_set(${q(object)},${q(project)},null,null)`)
  const live = (object,flag) => fixture.asJson(U.admin,`select osp_private.estimat_binding_live_set(${q(object)},${flag})`)
  const basis = (tx,b,l,data,kind) => tx.query(`insert into osp_private.estimat_vor_bases(id,link_id,kind,content_token,price_token,hash_schema_version,
    source_name,source_archived,source_deletion_marked,filters,rows,reviewed_by)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12)`,
  [b,l,kind,data.contentToken,data.priceToken,data.hashSchemaVersion,data.name,data.archived,data.deletionMarked,
    JSON.stringify(data.filters),JSON.stringify(buildEstimatBasis(data).rows),U.editA])
  const attach = (t,s,l,b,data,user,time) => db.write(who(user),async tx => {
    const object = (await tx.query('select osp_private.estimat_tender_require($1,$2,$3) as object',[t,'edit',data.projectId])).rows[0].object
    await tx.mark('internal')
    assert.equal(await store.writeContent(tx,data,{etag:ETAG,checkedAt:time,intervalSec:60}),true)
    await tx.query(`insert into osp_private.tender_vor_slots(id,tender_id,name,created_via,created_by,version_group_id) values($1,$2,'Слот','tender',$3,$1)`,[s,t,user])
    await tx.query(`insert into osp_private.estimat_vor_links(id,slot_id,tender_id,object_id,project_id,estimate_id,source_vor_id,
      source_vor_no,source_name,linked_by,linked_via) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'tender')`,
    [l,s,t,object,data.projectId,data.estimateId,data.vorId,data.vorNo,data.name,user])
    await basis(tx,b,l,data,'start')
    await tx.query('update osp_private.estimat_vor_links set start_basis_id=$2 where id=$1',[l,b])
  })

  before(async () => {
    fixture=await startSignalDb({ migrate:false })
    fixture.sql(`create table public.tenders(id uuid primary key,object_id uuid references public.objects(id) on delete set null,
      work_description text not null,status text not null,tender_type text not null default 'main',deleted_at timestamptz);
      create table public.s3_documents(id uuid primary key,owner_type text not null,owner_id uuid not null,s3_key text not null,
        file_name text,doc_category text,version_group_id uuid);
      alter table public.tenders enable row level security; alter table public.tenders force row level security;
      alter table public.s3_documents enable row level security; alter table public.s3_documents force row level security;
      create policy osp_internal on public.tenders for all using ((select osp_private.bypass())) with check ((select osp_private.bypass()));
      create policy osp_internal on public.s3_documents for all using ((select osp_private.bypass())) with check ((select osp_private.bypass()));`)
    assert.match(fixture.sql(read(check)), /^FAIL/m)
    assert.match(fixture.sqlError(read(ya(E5))).message,/требует каркаса/)
    fixture.applyFile(ya('20261111_api_keys'))
    fixture.applyFile(ya(E4))
    assert.match(fixture.sql(read(priceCheck)), /^FAIL/m)
    assert.match(fixture.sqlError(read(ya(PRICE))).message, /требует чтения 20270321/)
    fixture.applyFile(ya(E5)); fixture.applyFile(ya(E5))
    assert.doesNotMatch(fixture.sql(read(check)), /FAIL/)
    fixture.applyFile(ya(PRICE)); fixture.applyFile(ya(PRICE))
    for (const f of [priceCheck, priceBackup]) assert.doesNotMatch(fixture.sql(read(f)), /FAIL/)
    db=await fixture.serverDb({ max:4 })
    store=createEstimatLiveStore({db,now:()=>time,isReadOnly:()=>readOnly})
    fixture.sql(`insert into public.objects(id,name,address) values(${q(O.a)},'Тест А','А'),(${q(O.b)},'Тест Б','Б');
      insert into public.roles(key,label,object_scoped) values('admin','Администратор',false),('view','Просмотр',true),
        ('edit','Правка',true),('contractor','Подрядчик',false) on conflict(key) do nothing;
      insert into public.role_permissions(role,section,can_view,can_edit) values
        ('view','vors',true,false),('edit','tenders',true,true),('contractor','tenders',true,true);
      insert into public.counterparties(id,name) values(${q(CP)},'ООО Тест');
      insert into public.user_roles(user_id,role,is_approved,is_blocked,counterparty_id,object_ids) values
        (${q(U.admin)},'admin',true,false,null,'{}'),(${q(U.viewA)},'view',true,false,null,array[${q(O.a)}]::uuid[]),
        (${q(U.editA)},'edit',true,false,null,array[${q(O.a)}]::uuid[]),
        (${q(U.viewB)},'edit',true,false,null,array[${q(O.b)}]::uuid[]),
        (${q(U.contractor)},'contractor',true,false,${q(CP)},'{}'),(${q(U.blocked)},'admin',false,true,null,'{}'),
        (${q(U.pending)},'edit',false,false,null,'{}'),(${q(U.noScope)},'view',true,false,null,'{}');
      insert into public.tenders(id,object_id,work_description,status,tender_type) values
        (${q(T.a)},${q(O.a)},'А1','Подготовка ВОР','main'),(${q(T.a2)},${q(O.a)},'А2','Подготовка ВОР','main'),
        (${q(T.b)},${q(O.b)},'Б','Подготовка ВОР','main'),(${q(T.empty)},${q(O.a)},'Без слота','Подготовка ВОР','main'),
        (${q(T.materials)},${q(O.a)},'Материалы','Подготовка ВОР','materials');`)
    binding(O.a,P.a); live(O.a,true); binding(O.b,P.b); live(O.b,true)
    await attach(T.a,S.a,L.a,B.a,regular,U.editA,E0)
    await attach(T.a2,S.a2,L.a2,B.a2,regular,U.editA,E0+1)
    await attach(T.b,S.b,L.b,B.b,other,U.viewB,E0+2)
  })
  after(async () => { await fixture?.stop() })

  it('реальная роль не superuser, RLS закрывает также invoker views; summary под who, OR tenders/vors, без цен/кэша', async () => {
    assert.equal((await one('select not rolsuper and not rolbypassrls as safe from pg_roles where rolname=current_user')).safe,true)
    const hidden=await db.read(who(U.admin),async tx=>(await tx.query('select count(*)::int as n from osp_private.estimat_live_current_links')).rows[0].n)
    assert.equal(hidden,0)
    const sum=await store.readTender(who(U.viewA),T.a)
    assert.equal(sum.canEdit,false)
    assert.equal(sum.slots[0].targetVersion,'1')
    assert.equal(sum.slots[0].links[0].source.contentToken,regular.contentToken)
    assert.equal(sum.slots[0].links[0].acknowledgedToken,regular.contentToken)
    assert.equal(sum.slots[0].links[0].priceChanged,false)
    assert.equal(sum.slots[0].links[0].source.hasPayload,true)
    assert.doesNotMatch(JSON.stringify(sum), /priceToken|unitPrice|payloadSha256|s3_key|file_sha256/)
    assert.equal((await store.readTender(who(U.editA),T.a)).canEdit,true)
    assert.deepEqual((await store.readTender(who(U.viewA),T.empty)).slots,[])
    for (const user of [U.contractor,U.blocked,U.pending,U.unknown]) {
      await assertReject(store.readTender(who(user),T.a),'EM403')
      await assertReject(store.readLink(who(user),L.a),'EM403')
      await assertReject(store.refreshTender(who(user),T.a),'EM403')
    }
    for (const user of [U.viewB,U.noScope]) {
      await assertReject(store.readTender(who(user),T.a),'EM404')
      await assertReject(store.readLink(who(user),L.a),'EM404')
    }
    await assertReject(store.readTender(who(U.admin),T.materials),'EM404')
    await assertReject(store.readLink(who(U.admin),id(999)),'EM404')
    await assertReject(store.readLink(who(U.admin),L.a,{baseline:'invalid'}),'invalid')
    assert.equal(flags(U.viewA,`select osp_private.estimat_live_refresh_tender(${q(T.b)},now())`).code,'EM404')
  })

  it('Э5c: HTTP detail с реальными SQL-правами цен и охватом; summary и базис без цен', async () => {
    let runtimeTime=time
    const hash='a'.repeat(64)
    const runtime=createEstimatRuntime({db,config:{live:true,token:'estm_example.synthetic-pg-route',baseUrl:'https://estimat.example.invalid'},
      deps:{now:()=>runtimeTime,estimatClient:{sleep:async ms=>{runtimeTime+=ms},fetch:async url=>{
        if(url.endsWith('/capabilities'))return new Response(JSON.stringify({data:{role:'engineer',scopes:ESTIMAT_LIVE_SCOPES,
          projectId:null,expiresAt:null,apiVersion:'1.32.0',contractSha256:hash}}))
        if(url.endsWith('/openapi.json'))return new Response(JSON.stringify({info:{version:'1.32.0'},paths:{'/vors/{id}/content':{get:{}}}}),
          {headers:{'x-contract-sha256':hash}})
        assert.fail('Внутренние маршруты не читают внешнюю систему')
      }}}})
    runtime.store=store
    const app=Fastify({logger:false})
    installAccess(app,{authenticate:async(req,reply)=>{
      const uid=req.headers.authorization?.replace(/^Bearer /,'')
      if(!Object.values(U).includes(uid)){reply.code(401).send({error:'Войдите'});return null}
      return {user:{id:uid},who:who(uid)}
    },limiters:{estimatRefresh:createRateLimit({max:10,windowMs:60_000})},openRoutes:[],userStatus:{get:async uid=>({
      role:uid===U.admin?'admin':uid===U.contractor?'contractor':'view',is_approved:true,is_blocked:false,
      counterparty_id:uid===U.contractor?CP:null,
    })}})
    registerEstimatLive(app,{estimat:runtime,isReadOnly:()=>readOnly,now:()=>runtimeTime})
    const request=(url,uid)=>app.inject({method:'GET',url,...(uid?{headers:{authorization:'Bearer '+uid}}:{})})
    const summary='/api/estimat/tenders/'+T.a+'/live',detail='/api/estimat/links/'+L.a+'/live'
    const noPrices=value=>assert.doesNotMatch(JSON.stringify(value), /"(?:prices|unitPrice|total|priceToken|canViewPrices)"\s*:/)
    try{
      await app.ready()
      await runtime.capability.refresh()
      assert.equal(runtime.capability.active(),true,'метаданные реальных миграций 19/21/22 подтверждены')
      for(const uid of [U.viewA,U.admin]){
        const result=await request(summary,uid)
        assert.equal(result.statusCode,200,result.body);noPrices(result.json())
      }
      const viewer=await request(detail,U.viewA)
      assert.equal(viewer.statusCode,200,viewer.body);noPrices(viewer.json())
      const admin=await request(detail,U.admin)
      assert.equal(admin.statusCode,200,admin.body)
      const {prices,...safe}=admin.json()
      noPrices(safe)
      assert.deepEqual(prices.works,regular.rows.map(row=>({itemId:row.id,unitPrice:row.unitPrice,total:row.total})))
      assert.deepEqual(prices.materials,regular.rows.flatMap(row=>row.materials.map(m=>({itemId:row.id,materialId:m.id,unitPrice:m.unitPrice,total:m.total}))))
      // Та же SQL-авторизация, тот же сохранённый gzip — не текущие цены
      // после отказа, истечения свежести или остановки опроса.
      await writeSql("update osp_private.estimat_live_sources set status='error',error_code='timeout',fail_count=1 where source_vor_id=$1",[regular.vorId])
      try{
        assert.equal((await store.readLink(who(U.admin),L.a)).canViewPrices,false)
        const failed=await request(detail,U.admin);assert.equal(failed.statusCode,200,failed.body);assert.ok(failed.json().content);noPrices(failed.json())
      }finally{await writeSql("update osp_private.estimat_live_sources set status='ok',error_code=null,fail_count=0 where source_vor_id=$1",[regular.vorId])}
      await writeSql('update osp_private.estimat_live_sources set force_full=true where source_vor_id=$1',[regular.vorId])
      try{
        assert.equal((await store.readLink(who(U.admin),L.a)).canViewPrices,false)
        const forced=await request(detail,U.admin);assert.equal(forced.statusCode,200,forced.body);assert.equal(forced.json().link.fresh,false);assert.ok(forced.json().content);noPrices(forced.json());assert.doesNotMatch(forced.body,/forceFull/)
      }finally{await writeSql('update osp_private.estimat_live_sources set force_full=false where source_vor_id=$1',[regular.vorId])}
      const freshTime=runtimeTime;runtimeTime+=2*runtime.config.liveIntervalSec*1000+1000
      const stale=await request(detail,U.admin);assert.ok(stale.json().content);assert.equal(stale.json().link.fresh,false);noPrices(stale.json())
      runtimeTime=freshTime;runtime.config.live=false
      const off=await request(detail,U.admin);assert.ok(off.json().content);assert.equal(off.json().enabled,false);noPrices(off.json())
      runtime.config.live=true

      for(const [uid,status] of [[undefined,401],[U.contractor,403],[U.viewB,404]]){
        const result=await request(detail,uid)
        assert.equal(result.statusCode,status,result.body);noPrices(result.json())
      }
    }finally{await runtime.stop();await app.close()}
  })

  it('Э5d: право вручную, текущий снимок и общие права в одном SELECT, scope и активность обязательны', async () => {
    const allowed = (uid, link = L.a, opts) => fixture.asJson(uid,
      `select to_jsonb(osp_private.estimat_price_view_allowed(${q(link)}))`, opts)
    assert.equal(fixture.sqlJson("select count(*) from public.role_permissions where section='estimat_prices'"), 0)
    assert.equal(allowed(U.admin), true, 'активный администратор по обычному праву')
    assert.equal(allowed(U.admin, id(999)), false)
    assert.equal(allowed(U.admin, L.a, { role: 'service_role' }), false, 'нужен реальный сотрудник')
    assert.equal(fixture.sqlJson(`select to_jsonb(osp_private.estimat_price_view_allowed(${q(L.a)}))`), false)
    assert.equal((await store.readLink(who(U.admin),L.a)).canViewPrices, true)
    assert.equal((await store.readLink(who(U.viewA),L.a)).canViewPrices, false)
    assert.equal((await store.readLink(who(U.editA),L.a)).canViewPrices, false, 'правка тендеров не даёт цены')
    assert.doesNotMatch(JSON.stringify(await store.readTender(who(U.admin),T.a)), /canViewPrices|unitPrice|priceToken/)

    // Только администратор назначает эту строку в существующих правах, сама миграция ничего не выдала.
    assert.equal(fixture.sqlError("insert into public.role_permissions(role,section,can_view,can_edit) values('contractor','estimat_prices',true,false)").code, '23514')
    assert.equal(fixture.sqlError("insert into public.role_permissions(role,section,can_view,can_edit) values('edit','estimat_prices',true,true)").code, '23514')
    fixture.sql(`insert into public.roles(key,label,object_scoped) values ('price_only','Только цены',false);
      insert into public.user_roles(user_id,role,is_approved,is_blocked,counterparty_id,object_ids) values
        (${q(id(81))},'price_only',true,false,null,'{}'),
        (${q(id(82))},'view',true,false,${q(CP)},array[${q(O.a)}]::uuid[]);
      insert into public.role_permissions(role,section,can_view,can_edit) values
        ('view','estimat_prices',true,false), ('edit','estimat_prices',true,false), ('price_only','estimat_prices',true,false)`)
    for (const uid of [U.contractor,U.blocked,U.pending,U.unknown,U.noScope,U.viewB,id(81),id(82)]) {
      assert.equal(allowed(uid), false, 'право только активному сотруднику с общим доступом и охватом')
    }
    assert.equal(allowed(U.viewA,L.b), false)
    assert.equal(allowed(U.viewB,L.b), true)
    assert.equal(allowed(U.viewA), true)
    assert.equal(allowed(U.editA), true)
    await assertReject(store.readLink(who(id(81)),L.a),'EM403')
    await assertReject(store.readLink(who(id(82)),L.a),'EM403')

    const statements = []
    const observedDb = { ...db,read:(actor, fn)=>db.read(actor, tx=>fn({...tx,query:(sql,args)=>{
      statements.push(sql)
      return tx.query(sql,args)
    }})) }
    const observed = createEstimatLiveStore({db:observedDb,now:()=>time})
    const detail = await observed.readLink(who(U.viewA),L.a)
    assert.equal(statements.length,1,'ACL не отдельным снимком')
    assert.match(statements[0], /estimat_price_view_allowed\(\$1\).*as can_view_prices[\s\S]*estimat_live_read_link\(\$1,\$2,\$3\)/)
    assert.equal(detail.canViewPrices,true)
    assert.deepEqual(detail.data,regular)

    // Повтор сохраняет выданные права; откат при наличии выдачи не удаляет их.
    const grants = () => fixture.sqlJson("select jsonb_agg(to_jsonb(p) - 'estimat_price_role' order by role) from public.role_permissions p where section='estimat_prices'")
    const original = grants()
    fixture.applyFile(ya(PRICE)); assert.deepEqual(grants(),original)
    assert.match(fixture.sqlError(read(priceRollback)).message,/Откат запрещён/)
    assert.deepEqual(grants(),original)
    assert.equal(allowed(U.viewA),true)
    fixture.sql("update public.role_permissions set can_view=false where section='estimat_prices'")
    const deniedRows=grants()
    assert.equal((await store.readLink(who(U.viewA),L.a)).canViewPrices,false,'отзыв действует при следующем чтении')
    fixture.sql(read(priceRollback)); fixture.sql(read(priceRollback))
    assert.deepEqual(grants(),deniedRows)
    assert.match(fixture.sql(read(priceCheck)),/^FAIL/m)
    await assertReject(store.readLink(who(U.viewA),L.a),'42883')
    fixture.applyFile(ya(PRICE))
    assert.deepEqual(grants(),deniedRows)
    assert.doesNotMatch(fixture.sql(read(priceCheck)),/FAIL/)
    // Оставляем ручную выдачу роли просмотра: последующие сценарии frozen/ended/нет payload
    // должны отказать даже этому сотруднику, а не только из-за отсутствия права.
    fixture.sql("update public.role_permissions set can_view=true where section='estimat_prices' and role='view'")
    assert.equal((await store.readLink(who(U.viewA),L.a)).canViewPrices,true)
  })

  it('Э5d: выдача цен принадлежит существующей роли, повтор ключа не наследует право, гонки FK без сирот', async () => {
    const key = 'temp_price_role'
    const grant = `insert into public.role_permissions(role,section,can_view,can_edit) values('${key}','estimat_prices',true,false)`
    const create = `insert into public.roles(key,label,object_scoped) values ('${key}','Синтетическая роль',false)`
    const remove = `delete from public.roles where key='${key}'`
    const grants = () => fixture.sqlJson(`select count(*) from public.role_permissions where role='${key}' and section='estimat_prices'`)
    assert.equal(fixture.sqlError(grant).code,'23503','выдача несуществующей роли запрещена')
    // Для остальных разделов FK не вводится, даже старому ключу без роли.
    fixture.sql(`insert into public.role_permissions(role,section,can_view,can_edit) values('${key}','tenders',true,false)`)
    fixture.sql(create)
    assert.equal(grants(),0)
    fixture.sql(grant)
    const uid=id(83)
    fixture.sql(`insert into public.user_roles(user_id,role,is_approved,is_blocked,object_ids) values(${q(uid)},'${key}',true,false,'{}')`)
    assert.equal((await store.readLink(who(uid),L.a)).canViewPrices,true)
    assert.equal(fixture.sqlError(`update public.roles set key='temp_price_renamed' where key='${key}'`).code,'23503','выдача не переносится')
    // Как в админке, перед удалением роли её сотрудников переводят на другую.
    fixture.sql(`update public.user_roles set role='view' where user_id=${q(uid)}`)
    fixture.sql(remove)
    assert.equal(grants(),0)
    assert.equal(fixture.sqlJson(`select count(*) from public.role_permissions where role='${key}' and section='tenders'`),1)
    fixture.sql(create)
    fixture.sql(`update public.user_roles set role='${key}' where user_id=${q(uid)}`)
    assert.equal((await store.readLink(who(uid),L.a)).canViewPrices,false,'тот же ключ не наследует цену')
    fixture.sql(`delete from public.user_roles where user_id=${q(uid)}`)

    // Конкурентные транзакции реальные: выдача первой держит key share, DELETE
    // ждёт её commit и каскадно удаляет выдачу. При DELETE первым выдача ждёт и
    // после commit удаления получает FK отказ. Оба порядка проверяются по факту блокировки.
    const a=await fixture.connect(), b=await fixture.connect()
    const begin=c=>c.query("begin; set local application_name='osp:internal'")
    const waitBlocked=async (waiter,holder)=>{
      for (let attempt=0;attempt<100;attempt++) {
        const row=await one('select $2::int = any(pg_blocking_pids($1)) as blocked',[waiter.processID,holder.processID])
        if (row.blocked) return
        await new Promise(resolve=>setTimeout(resolve,10))
      }
      assert.fail('ожидаемая блокировка выдачи/удаления не наблюдалась')
    }
    let waiting
    try {
      await begin(a); await a.query(grant)
      await begin(b)
      waiting=b.query(remove).then(()=>({ok:true}),error=>({ok:false,error}))
      await waitBlocked(b,a)
      await a.query('commit')
      assert.equal((await waiting).ok,true)
      await b.query('commit')
      assert.equal(grants(),0)
      fixture.sql(create)
      assert.equal(grants(),0)

      await begin(a); await a.query(remove)
      await begin(b)
      waiting=b.query(grant).then(()=>({ok:true}),error=>({ok:false,error}))
      await waitBlocked(b,a)
      await a.query('commit')
      const failed=await waiting
      assert.equal(failed.ok,false)
      assert.equal(failed.error.code,'23503')
      await b.query('rollback')
      assert.equal(grants(),0)
      fixture.sql(create)
      assert.equal(grants(),0)
    } finally {
      await a.query('rollback').catch(()=>{})
      if (waiting) await waiting.catch(()=>{})
      await b.query('rollback').catch(()=>{})
      fixture.sql(`delete from public.roles where key='${key}'; delete from public.role_permissions where role='${key}'`)
    }
  })

  it('due дедуплицирован, стабилен, только реальные действующие связи; ×3 только если все приостановлены',async () => {
    setTime(E0+61000)
    assert.deepEqual((await due()).map(x=>x.sourceVorId),[V.a,V.b])
    assert.deepEqual(await store.listDue({limit:1}),[{
      sourceVorId:V.a,projectId:P.a,estimateId:regular.estimateId,etag:ETAG,hasPayload:true,intervalMultiplier:1,
    }])
    await setStatus(T.a2,'Приостановка тендера')
    assert.equal((await due())[0].intervalMultiplier,1)
    await setStatus(T.a,'Приостановка тендера')
    assert.equal((await due())[0].intervalMultiplier,3)
    assert.equal((await store.readTender(who(U.viewA),T.a)).slots[0].links[0].source.intervalMultiplier,3)
    assert.equal(await changed(regular,time),true)
    assert.equal((await readSource(V.a)).next_due_at.toISOString(),iso(time+180000))
    await setStatus(T.a,'Подготовка ВОР'); await setStatus(T.a2,'Подготовка ВОР')
    // Даже если stored state ещё active (синтетически задержали пересчёт), binding выключен означает отсутствие current.
    fixture.sql('alter table osp_private.estimat_bindings disable trigger estimat_reconcile_binding')
    try {
      live(O.a,false)
      await setDue(V.a,time-1)
      assert.equal((await due()).some(v=>v.sourceVorId===V.a),false)
      assert.equal((await store.readLink(who(U.viewA),L.a)).data,null)
    } finally {
      fixture.sql('alter table osp_private.estimat_bindings enable trigger estimat_reconcile_binding')
      live(O.a,true)
    }
    assert.equal((await due()).some(v=>v.sourceVorId===V.a),true)
  })

  it('получение 200 с точной тройкой; старые ответы/чужая тройка не переписывают более свежий результат',async () => {
    setTime(E0+100000)
    const data=change(regular,'1')
    assert.equal(await changed(data,time),true)
    const snap=await sourceView(V.a)
    await assertReject(store.saveContent(target(regular),{...data,projectId:P.b},{checkedAt:time+1,intervalSec:60}),'source_mismatch')
    assert.equal(await changed(regular,time-1),false)
    assert.equal(await changed(regular,time),false)
    assert.equal(await store.markFailure(target(regular),{status:'error',errorCode:'timeout',checkedAt:time-1000,intervalSec:60}),false)
    assert.equal(await store.markNotModified(target(regular),{checkedAt:time-500,intervalSec:60}),false)
    assert.deepEqual(await sourceView(V.a),snap)
    const link=await store.readLink(who(U.viewA),L.a)
    assert.deepEqual(link.data,data)
    assert.equal(link.basis.basisId,B.a,'ack пока отсутствует, начальный базис')
    assert.equal(link.link.priceChanged,true)
    const summary=await store.readTender(who(U.viewA),T.a)
    assert.equal(summary.slots[0].links[0].priceChanged,true)
    assert.ok(!JSON.stringify(summary).includes(data.priceToken))
    // Повторное E6 upsert с более старой проверкой не меняет кэш и должен сообщить false.
    assert.equal(await db.write(who(U.editA),async tx=>{
      await tx.query('select osp_private.estimat_tender_require($1,$2,$3)',[T.a,'edit',P.a])
      await tx.mark('internal')
      return store.writeContent(tx,regular,{etag:ETAG,checkedAt:time-10,intervalSec:60})
    }),false)
    await assertReject(db.write(null,tx=>store.writeContent(tx,{...regular,estimateId:other.estimateId},{checkedAt:time+1,intervalSec:60})),'source_mismatch')
    // Реальная гонка: старый poll ожидает строку, в другой транзакции уже записана более новая проверка.
    const holder=await fixture.connect()
    let lagging
    try {
      await holder.query('begin')
      await holder.query("set local application_name='osp:internal'")
      await holder.query('update osp_private.estimat_live_sources set checked_at=$2,ok_at=$2 where source_vor_id=$1',[V.a,new Date(time+1000)])
      lagging=changed(regular,time+500)
      await waitPollLock()
      await holder.query('commit')
      assert.equal(await lagging,false)
      assert.equal((await readSource(V.a)).checked_at.toISOString(),iso(time+1000))
      assert.equal((await readSource(V.a)).content_token,data.contentToken)
    } finally { await holder.query('rollback').catch(()=>{}); if (lagging) await lagging.catch(()=>{}) }
  })

  it('сбои 1→30 минут, Retry-After длиннее и от окончания; 304 восстанавливает ok не меняя снимок',async () => {
    const initial=await sourceView(V.a)
    setTime(E0+200000)
    assert.equal(await store.markFailure(target(regular),{status:'error',errorCode:'секретная строка',checkedAt:time-10000,intervalSec:60}),true)
    let row=await sourceView(V.a)
    assert.equal(row.error_code,'error')
    assert.equal(row.next_due_at.toISOString(),iso(time+60000))
    assert.equal(row.payload,initial.payload)
    assert.equal(row.payload_sha256,initial.payload_sha256)
    assert.equal(row.ok_at.toISOString(),initial.ok_at.toISOString())
    setTime(time+20000)
    const retry=4*3600000
    assert.equal(await store.markFailure(target(regular),{status:'not_found',errorCode:'not_found',checkedAt:time-10000,retryAfterMs:retry,intervalSec:60}),true)
    row=await sourceView(V.a)
    assert.equal(row.status,'not_found')
    assert.equal(row.next_due_at.toISOString(),iso(time+retry))
    assert.equal(row.retry_after_until.toISOString(),iso(time+retry))
    assert.equal(row.payload,initial.payload)
    setTime(time+120000)
    assert.equal(await store.refreshTender(who(U.viewA),T.a),0)
    assert.equal((await due()).some(x=>x.sourceVorId===V.a),false)
    setTime(row.retry_after_until.getTime()+1)
    assert.equal((await due()).some(x=>x.sourceVorId===V.a),true)
    assert.equal(await store.markNotModified(target(regular),{etag:ETAG,checkedAt:time,intervalSec:60}),true)
    row=await sourceView(V.a)
    assert.equal(row.status,'ok'); assert.equal(row.fail_count,0); assert.equal(row.error_code,null)
    assert.equal(row.retry_after_until,null)
    assert.equal(row.checked_at.toISOString(),iso(time)); assert.equal(row.ok_at.toISOString(),iso(time))
    assert.equal(row.payload,initial.payload); assert.equal(row.content_token,initial.content_token)
    assert.equal(await store.markNotModified({...target(regular),etag:'W/"old"'},{checkedAt:time+1,intervalSec:60}),false)
    for (let i=0;i<7;i++) {
      setTime(time+1000)
      assert.equal(await store.markFailure(target(other),{status:failureStatus[i%4],errorCode:'timeout',checkedAt:time,intervalSec:60}),true)
      assert.equal((await readSource(V.b)).next_due_at.toISOString(),iso(time+Math.min(1800,60*2**i)*1000))
    }
    setTime(time+1000)
    assert.equal(await changed(other,time),true)
  })

  it('один HTTP entity-tag, слабое сравнение для 304, несовпадающий ответ не меняет кэш',async () => {
    setTime(time+1000)
    const t=target(regular)
    for (const etag of ['*','"one","two"','unquoted','W/"a b"','W/"snapshot"\n','W/"snapshot"\r']) {
      await assertReject(store.saveContent(t,regular,{checkedAt:time,intervalSec:60,etag}),'invalid')
      await assertReject(store.writeContent({},regular,{checkedAt:time,intervalSec:60,etag}),'invalid')
      await assertReject(store.markNotModified(t,{checkedAt:time,intervalSec:60,etag}),'cache_corrupt')
    }
    assert.equal(await store.markNotModified(t,{checkedAt:time,intervalSec:60,etag:'"snapshot"'}),true)
    const strong=await sourceView(V.a)
    assert.equal(strong.etag,'"snapshot"')
    setTime(time+1000)
    await assertReject(store.markNotModified(t,{checkedAt:time,intervalSec:60,etag:'W/"other"'}),'cache_corrupt')
    assert.deepEqual(await sourceView(V.a),strong)
    assert.equal(await store.markNotModified(t,{checkedAt:time,intervalSec:60}),true,'нет ETag ответа, сравнение с кэшем слабое')
    assert.equal((await readSource(V.a)).etag,'"snapshot"')
    // У старых данных мог быть некорректный тег. Не передаём wildcard/список наружу.
    await writeSql("update osp_private.estimat_live_sources set etag='*' where source_vor_id=$1",[V.a])
    await setDue(V.a,time-1)
    assert.equal((await due()).find(x=>x.sourceVorId===V.a).etag,null)
    setTime(time+1000)
    assert.equal(await changed(regular,time),true)
  })

  it('refresh только источники своего тендера, проверка старше 60 с; Retry-After и чужие источники не трогаются',async () => {
    setTime(time+61000)
    await setDue(V.a,time+100000); await setDue(V.b,time+100000)
    const b=await sourceView(V.b)
    assert.equal(await store.refreshTender(who(U.viewA),T.a),1)
    assert.equal((await readSource(V.a)).next_due_at.toISOString(),iso(time))
    assert.deepEqual(await sourceView(V.b),b)
    assert.equal(await store.refreshTender(who(U.viewA),T.a),0)
    assert.equal(await store.refreshTender(who(U.viewA),T.empty),0)
    setTime(time+10)
    assert.equal(await changed(regular,time),true)
    await setDue(V.a,time+120000)
    assert.equal(await store.refreshTender(who(U.viewA),T.a),0,'недавняя проверка')
    await assertReject(store.refreshTender(who(U.viewB),T.a),'EM404')
  })

  it('readLink выбирает один ack/release (fallback start), выпуск неизменяем; frozen/ended не читают общий живой кэш',async () => {
    await db.write(null,async tx=>{
      await basis(tx,B.ack,L.a,regular,'ack')
      await basis(tx,B.release,L.a,regular,'release')
      await tx.query("insert into osp_private.estimat_vor_releases(id,slot_id,link_id,seq,content_token,generator_version,created_by) values($1,$2,$3,1,$4,'v1',$5)",[R,S.a,L.a,regular.contentToken,U.editA])
      await tx.query(`update osp_private.estimat_vor_releases set status='ready',basis_id=$2,s3_key=$3,file_sha256=$4,file_size=10,snapshot_sha256=$4 where id=$1`,
      [R,B.release,`estimat-releases/${T.a}/${S.a}/${R}.xlsx`,'1'.repeat(64)])
      await tx.query('update osp_private.estimat_vor_links set ack_basis_id=$2,last_release_id=$3 where id=$1',[L.a,B.ack,R])
    })
    assert.equal((await store.readLink(who(U.viewA),L.a,{baseline:'ack'})).basis.basisId,B.ack)
    assert.equal((await store.readLink(who(U.viewA),L.a,{baseline:'release'})).basis.basisId,B.release)
    assert.equal((await store.readLink(who(U.viewA),L.a2,{baseline:'release'})).basis.basisId,B.a2)
    const link=(await store.readTender(who(U.viewA),T.a)).slots[0].links[0]
    assert.equal(link.releases[0].releaseId,R)
    assert.ok(!JSON.stringify(link).includes('estimat-releases/'))
    await setStatus(T.a,'Завершен')
    setTime(time+1000)
    const later=change(regular,'4')
    assert.equal(await changed(later,time),true,'у другого тендера источник ещё актуален')
    const frozen=await store.readLink(who(U.viewA),L.a,{baseline:'release'})
    assert.equal(frozen.data,null); assert.equal(frozen.canViewPrices,false); assert.equal(frozen.link.source,null); assert.equal(frozen.basis.basisId,B.release)
    await writeSql("update osp_private.estimat_vor_links set state='ended',end_reason='unlinked',ended_at=now(),ended_by=$2 where id=$1",[L.a,U.editA])
    const ended=await store.readLink(who(U.viewA),L.a)
    assert.equal(ended.data,null); assert.equal(ended.canViewPrices,false)
    assert.equal((await store.readLink(who(U.admin),L.a)).canViewPrices,false)
    assert.deepEqual((await store.readLink(who(U.viewA),L.a2)).data,later)
    assert.equal(await store.refreshTender(who(U.viewA),T.a),0)
  })

  it('переназначение тендера не раскрывает source/basis прежнего объекта; полная тройка и текущий охват даже при stale state',async () => {
    fixture.sql('alter table public.tenders disable trigger estimat_reconcile_tender')
    try {
      await writeSql('update public.tenders set object_id=$2 where id=$1',[T.a2,O.b])
      await assertReject(store.readTender(who(U.viewA),T.a2),'EM404')
      await assertReject(store.readLink(who(U.viewA),L.a2),'EM404')
      await assertReject(store.readLink(who(U.viewB),L.a2),'EM404')
      assert.deepEqual((await store.readTender(who(U.viewB),T.a2)).slots,[])
      const admin=await store.readLink(who(U.admin),L.a2)
      assert.equal(admin.data,null); assert.equal(admin.canViewPrices,false); assert.equal(admin.link.current,false); assert.equal(admin.link.state,'frozen')
      await setDue(V.a,time-1)
      assert.equal((await due()).some(x=>x.sourceVorId===V.a),false)
    } finally {
      fixture.sql('alter table public.tenders enable trigger estimat_reconcile_tender')
      await writeSql('update public.tenders set object_id=$2 where id=$1',[T.a2,O.a])
    }
    assert.equal((await store.readLink(who(U.viewA),L.a2)).link.current,true)
  })

  it('SQL не передаёт oversized bytea даже перед проверкой кодеком; длина отличает от пустого кэша',async () => {
    // Небольшой тестовый буфер больше малого настроенного предела, не десятки МиБ памяти.
    const oversized=Buffer.alloc(70000,42)
    await writeSql('update osp_private.estimat_live_sources set payload=$2,payload_sha256=$3 where source_vor_id=$1',
      [V.a,oversized,digest(oversized)])
    const row=await db.read(who(U.viewA),async tx=>(await tx.query('select * from osp_private.estimat_live_read_link($1,$2,$3)',
      [L.a2,'ack',65636])).rows[0])
    assert.equal(row.payload,null)
    assert.equal(row.payload_length,oversized.length)
    assert.equal(row.meta.link.source.hasPayload,true)
    await assertReject(db.read(who(U.viewA),tx=>tx.query('select * from osp_private.estimat_live_read_link($1,$2,$3)',
      [L.a2,'ack',67174401])),'EM422')
    let checkedBound=false
    const observedDb={...db,write:(actor,fn)=>db.write(actor,tx=>fn({...tx,query:async(sql,args)=>{
      const result=await tx.query(sql,args)
      if (sql.includes('as "payloadLength"') && sql.includes('for update')) {
        checkedBound=true
        assert.equal(args[4],65636)
        assert.equal(result.rows[0].payload,null)
        assert.equal(result.rows[0].payloadLength,oversized.length)
      }
      return result
    }}))}
    const small=createEstimatLiveStore({db:observedDb,now:()=>time,maxBytes:100})
    await assertReject(small.readLink(who(U.viewA),L.a2),'too_large')
    assert.equal((await readSource(V.a)).force_full,false,'без hook чтение не пишет')
    setTime(time+1000)
    const smallWritable=createEstimatLiveStore({db:observedDb,now:()=>time,maxBytes:100,isReadOnly:()=>false})
    await assertReject(smallWritable.markNotModified(target(regular),{checkedAt:time,intervalSec:60}),'too_large')
    assert.equal(checkedBound,true)
    assert.equal(await changed(regular,time),true)
  })

  it('невалидный checksum или метаданные не становятся свежими по 304; readLink отказ безопасный, 200 восстанавливает',async () => {
    await writeSql("update osp_private.estimat_live_sources set payload_sha256=$2 where source_vor_id=$1",[V.a,'0'.repeat(64)])
    const corrupt=await sourceView(V.a)
    readOnly=true
    try {
      await assertReject(store.readLink(who(U.viewA),L.a2),'cache_corrupt')
      assert.deepEqual(await sourceView(V.a),corrupt,'read-only barrier')
    } finally { readOnly=false }
    await assertReject(store.readLink(who(U.viewB),L.a2),'EM404')
    const denied=await db.write(who(U.viewB),async tx=>(await tx.query('select osp_private.estimat_live_flag_corrupt($1,$2,$3,$4,$5) as ok',
      [L.a2,corrupt.payload_sha256,corrupt.ok_at,new Date(time),'cache_corrupt'])).rows[0].ok)
    assert.equal(denied,false)
    assert.deepEqual(await sourceView(V.a),corrupt)
    await assertReject(store.readLink(who(U.viewA),L.a2),'cache_corrupt')
    const invalidated=await sourceView(V.a)
    assert.equal(invalidated.force_full,true)
    assert.equal(invalidated.status,'error')
    assert.equal(invalidated.checked_at.toISOString(),corrupt.checked_at.toISOString(),'чтение не является внешней проверкой')
    assert.equal(invalidated.ok_at.toISOString(),corrupt.ok_at.toISOString())
    assert.equal(invalidated.payload,corrupt.payload)
    assert.equal(invalidated.content_token,corrupt.content_token)
    assert.ok(invalidated.next_due_at.getTime()>=Math.max(time,corrupt.checked_at.getTime()+60000))
    setTime(time+1000)
    await assertReject(store.markNotModified(target(regular),{checkedAt:time,intervalSec:60}),'cache_corrupt')
    assert.equal(await store.markFailure(target(regular),{checkedAt:time,intervalSec:60,status:'error',errorCode:'cache_corrupt'}),true)
    assert.equal((await readSource(V.a)).etag,ETAG,'старый снимок не меняем даже после ошибки checksum')
    setTime(time+61000)
    assert.equal(await store.markFailure(target(regular),{checkedAt:time,intervalSec:60,status:'error',errorCode:'database_busy'}),true)
    const busy=await readSource(V.a)
    assert.equal(busy.error_code,'database_busy'); assert.equal(busy.force_full,true)
    setTime(busy.next_due_at.getTime()+1)
    const retry=(await due()).find(x=>x.sourceVorId===V.a)
    assert.equal(retry.etag,null,'после ошибки кэша нужен безусловный GET 200, даже после другого сбоя')
    await assertReject(store.markNotModified(target(regular),{checkedAt:time,intervalSec:60}),'cache_corrupt')
    assert.equal(await store.saveContent(retry,regular,{etag:ETAG,checkedAt:time,intervalSec:60}),true)
    assert.equal((await readSource(V.a)).force_full,false)
    await writeSql("update osp_private.estimat_live_sources set name='Метаданные расходятся' where source_vor_id=$1",[V.a])
    // Сначала 304, чтобы отказ доказал именно сверку метаданных, а не уже установленный flag.
    setTime(time+1000)
    await assertReject(store.markNotModified(target(regular),{checkedAt:time,intervalSec:60}),'cache_corrupt')
    await assertReject(store.readLink(who(U.viewA),L.a2),'cache_corrupt')
    assert.equal(await changed(regular,time),true)
    assert.deepEqual((await store.readLink(who(U.viewA),L.a2)).data,regular)
    // Первый сбой не притворяется успешным снимком; получить 304 без payload нельзя.
    const v=id(90),s=id(91),l=id(92)
    await db.write(null,async tx=>{
      await tx.query("insert into osp_private.estimat_live_sources(source_vor_id,project_id,estimate_id,status) values($1,$2,$3,'error')",[v,P.a,regular.estimateId])
      await tx.query("insert into osp_private.tender_vor_slots(id,tender_id,name,created_via,created_by) values($1,$2,'Сбой','tender',$3)",[s,T.empty,U.editA])
      await tx.query(`insert into osp_private.estimat_vor_links(id,slot_id,tender_id,object_id,project_id,estimate_id,source_vor_id,source_vor_no,source_name,linked_by,linked_via)
        values($1,$2,$3,$4,$5,$6,$7,1,'Сбой',$8,'tender')`,[l,s,T.empty,O.a,P.a,regular.estimateId,v,U.editA])
    })
    const miss={sourceVorId:v,projectId:P.a,estimateId:regular.estimateId,etag:null,hasPayload:false,intervalMultiplier:1}
    const empty=await store.readLink(who(U.viewA),l)
    assert.equal(empty.data,null); assert.equal(empty.canViewPrices,false)
    assert.equal((await store.readLink(who(U.admin),l)).canViewPrices,false)
    await assertReject(store.markNotModified(miss,{checkedAt:time+1,intervalSec:60}),'cache_corrupt')
    assert.equal(await store.markFailure(miss,{status:'selection_unknown',errorCode:'vor_selection_unknown',checkedAt:time+1,intervalSec:60}),true)
    await writeSql('delete from public.tenders where id=$1',[T.empty])
  })

  it('CAS порчи наблюдавшегося снимка не инвалидирует более новый 200',async () => {
    // Порча только метаданных; новый 200 того же DTO имеет тот же gzip/hash, но более новый ok_at.
    await writeSql("update osp_private.estimat_live_sources set name='Старая повреждённая шапка' where source_vor_id=$1",[V.a])
    const oldHash=(await readSource(V.a)).payload_sha256
    const observed=deferred(), release=deferred()
    const gatedDb={...db,read:async(actor,fn)=>{
      const row=await db.read(actor,fn)
      observed.resolve()
      await release.promise
      return row
    }}
    const gated=createEstimatLiveStore({db:gatedDb,now:()=>time,isReadOnly:()=>false})
    const pending=gated.readLink(who(U.viewA),L.a2)
    try {
      await Promise.race([observed.promise,pending.then(()=>{throw new Error('операция завершилась до контрольной точки')})])
      setTime(time+1000)
      assert.equal(await changed(regular,time),true)
      const newer=await sourceView(V.a)
      assert.equal(newer.payload_sha256,oldHash)
      release.resolve()
      await assertReject(pending,'cache_corrupt')
      assert.deepEqual(await sourceView(V.a),newer)
      assert.equal(newer.force_full,false)
    } finally { release.resolve(); await pending.catch(()=>{}) }
  })

  it('сбой между чтением и CAS не заменил снимок: флаг сохраняет отказ EstiMat и соблюдает минуту/Retry-After',async () => {
    for (const [status,errorCode,retryAfterMs] of [
      ['not_found','not_found',0], ['selection_unknown','vor_selection_unknown',240000],
    ]) {
      await writeSql("update osp_private.estimat_live_sources set name='Повреждённая шапка' where source_vor_id=$1",[V.a])
      const old=await sourceView(V.a)
      const observed=deferred(), release=deferred()
      const gatedDb={...db,read:async(actor,fn)=>{
        const row=await db.read(actor,fn)
        observed.resolve(); await release.promise
        return row
      }}
      const gated=createEstimatLiveStore({db:gatedDb,now:()=>time,isReadOnly:()=>false})
      const pending=gated.readLink(who(U.viewA),L.a2)
      try {
        await Promise.race([observed.promise,pending.then(()=>{throw new Error('операция завершилась до контрольной точки')})])
        setTime(time+1000)
        assert.equal(await store.markFailure(target(regular),{checkedAt:time,intervalSec:60,status,errorCode,retryAfterMs}),true)
        const failure=await sourceView(V.a)
        assert.equal(failure.ok_at.toISOString(),old.ok_at.toISOString())
        assert.equal(failure.force_full,false)
        assert.notEqual(failure.checked_at.toISOString(),old.checked_at.toISOString())
        setTime(time+1000) // прочитанный снимок испорчен, последняя попытка была всего секунду назад
        release.resolve()
        await assertReject(pending,'cache_corrupt')
        const flagged=await sourceView(V.a)
        assert.equal(flagged.force_full,true)
        assert.equal(flagged.status,status); assert.equal(flagged.error_code,errorCode)
        assert.equal(flagged.checked_at.toISOString(),failure.checked_at.toISOString())
        assert.equal(flagged.ok_at.toISOString(),failure.ok_at.toISOString())
        assert.equal(flagged.payload,failure.payload)
        assert.equal(flagged.next_due_at.toISOString(),iso(Math.max(time,failure.checked_at.getTime()+60000,
          failure.retry_after_until?.getTime()??0)))
        assert.equal((await due()).some(x=>x.sourceVorId===V.a),false)
        setTime(flagged.next_due_at.getTime()+1)
        assert.equal((await due()).find(x=>x.sourceVorId===V.a).etag,null)
        assert.equal(await changed(regular,time),true)
      } finally { release.resolve(); await pending.catch(()=>{}) }
    }
  })

  it('приостановка после eligibility меняет финальный множитель 200 и 304 на ×3',async () => {
    for (const operation of [
      (s,t,o)=>s.saveContent(t,regular,o),(s,t,o)=>s.markNotModified(t,o),
    ]) {
      await setStatus(T.a2,'Подготовка ВОР')
      setTime(time+1000)
      const observed=deferred(), release=deferred()
      const gatedDb={...db,write:(actor,fn)=>db.write(actor,tx=>fn({...tx,query:async(sql,args)=>{
        const r=await tx.query(sql,args)
        if (sql.startsWith('select case when bool_and') && sql.includes('estimat_live_current_links')) {
          assert.equal(r.rows[0].multiplier,1)
          observed.resolve()
          await release.promise
        }
        return r
      }}))}
      const gated=createEstimatLiveStore({db:gatedDb,now:()=>time,isReadOnly:()=>false})
      const pending=operation(gated,target(regular),{checkedAt:time,intervalSec:60,etag:ETAG})
      try {
        await Promise.race([observed.promise,pending.then(()=>{throw new Error('операция завершилась до контрольной точки')})])
        await setStatus(T.a2,'Приостановка тендера')
        release.resolve()
        assert.equal(await pending,true)
        assert.equal((await readSource(V.a)).next_due_at.toISOString(),iso(time+180000))
      } finally { release.resolve(); await pending.catch(()=>{}) }
    }
    await setStatus(T.a2,'Подготовка ВОР')
  })

  it('после SELECT eligibility перед самой записью связь заморожена: 200/304/failure ничего не меняют',async () => {
    const t=target(regular)
    for (const operation of [
      (s,opts)=>s.saveContent(t,change(regular,'5'),opts),
      (s,opts)=>s.markNotModified(t,opts),
      (s,opts)=>s.markFailure(t,{...opts,status:'error',errorCode:'timeout'}),
    ]) {
      await setStatus(T.a2,'Подготовка ВОР')
      setTime(time+1000)
      const before=await sourceView(V.a)
      const observed=deferred(), release=deferred()
      const gatedDb={...db,write:(actor,fn)=>db.write(actor,tx=>fn({...tx,query:async(sql,args)=>{
        const r=await tx.query(sql,args)
        if (sql.includes('having count(*)>0') && sql.includes('estimat_live_current_links')) {
          observed.resolve()
          await release.promise
        }
        return r
      }}))}
      const gated=createEstimatLiveStore({db:gatedDb,now:()=>time,isReadOnly:()=>false})
      const pending=operation(gated,{checkedAt:time,intervalSec:60,etag:ETAG})
      try {
        await Promise.race([observed.promise,pending.then(()=>{throw new Error('операция завершилась до контрольной точки')})])
        await setStatus(T.a2,'Завершен')
        release.resolve()
        assert.equal(await pending,false)
        assert.deepEqual(await sourceView(V.a),before)
      } finally { release.resolve(); await pending.catch(()=>{}) }
    }
    await setStatus(T.a2,'Подготовка ВОР')
  })

  it('остановка или переход в read-only после eligibility не начинает UPDATE снимка/срока',async () => {
    for (const barrier of [false,true]) for (const operation of [
      (s,t,o)=>s.saveContent(t,regular,o),(s,t,o)=>s.markNotModified(t,o),
      (s,t,o)=>s.markFailure(t,{...o,status:'error',errorCode:'timeout'}),
    ]) {
      const controller=new AbortController()
      let readOnlyNow=false
      setTime(time+1000)
      const before=await sourceView(V.a), observed=deferred(), release=deferred()
      const gatedDb={...db,write:(actor,fn)=>db.write(actor,tx=>fn({...tx,query:async(sql,args)=>{
        const r=await tx.query(sql,args)
        if (sql.includes('having count(*)>0') && sql.includes('estimat_live_current_links')) {
          observed.resolve()
          await release.promise
        }
        return r
      }}))}
      const gated=createEstimatLiveStore({db:gatedDb,now:()=>time,isReadOnly:()=>readOnlyNow})
      const pending=operation(gated,target(regular),{checkedAt:time,intervalSec:60,signal:controller.signal})
      try {
        await Promise.race([observed.promise,pending.then(()=>{throw new Error('операция завершилась до контрольной точки')})])
        if (barrier) readOnlyNow=true; else controller.abort()
        release.resolve()
        assert.equal(await pending,false)
        assert.deepEqual(await sourceView(V.a),before)
      } finally { release.resolve(); await pending.catch(()=>{}) }
    }
  })

  it('ответ опроса после закрытия/отвязки или физического удаления не записывается и не воссоздаёт источник',async () => {
    await setDue(V.a,time-1)
    const pending=(await due()).find(x=>x.sourceVorId===V.a)
    assert.ok(pending)
    const before=await sourceView(V.a)
    setTime(time+1000)
    const holder=await fixture.connect()
    let result
    try {
      await holder.query('begin')
      await holder.query("set local application_name='osp:internal'")
      await holder.query('select 1 from osp_private.estimat_live_sources where source_vor_id=$1 for update',[V.a])
      result=store.saveContent(pending,change(regular,'5'),{checkedAt:time,intervalSec:60})
      await waitPollLock()
      await setStatus(T.a2,'Завершен')
      await holder.query('commit')
      assert.equal(await result,false,'после ожидания row lock проверили живую связь заново')
    } finally { await holder.query('rollback').catch(()=>{}); if (result) await result.catch(()=>{}) }
    assert.equal(await store.markFailure(pending,{status:'error',errorCode:'timeout',checkedAt:time,intervalSec:60}),false)
    assert.equal(await store.markNotModified(pending,{checkedAt:time,intervalSec:60}),false)
    assert.deepEqual(await sourceView(V.a),before)
    await writeSql('delete from public.tenders where id=$1',[T.a2])
    await writeSql('delete from public.tenders where id=$1',[T.a])
    assert.equal(await readSource(V.a),undefined)
    assert.equal(await store.saveContent(pending,regular,{checkedAt:time+1,intervalSec:60}),false)
    assert.equal(await readSource(V.a),undefined)
  })

  it('откат чтения сохраняет данные, старые схемы отказывают, повторная миграция возвращает чтение',async () => {
    setTime(time+1000)
    assert.equal(await store.markFailure(target(other),{checkedAt:time,intervalSec:60,status:'error',errorCode:'cache_corrupt'}),true)
    const remaining=await sourceView(V.b)
    assert.equal(remaining.force_full,true)
    assert.doesNotMatch(fixture.sql(read(backup)),/FAIL/m)
    // Откатываем по порядку зависимостей, сохраняя отозванные строки прав.
    fixture.sql("update public.role_permissions set can_view=false where section='estimat_prices'")
    fixture.sql(read(priceRollback))
    fixture.pgdb.exec(`SET ROLE ${OWNER};\n${read(rollback)}`)
    fixture.pgdb.exec(`SET ROLE ${OWNER};\n${read(rollback)}`)
    assert.match(fixture.sql(read(check)),/^FAIL/m)
    assert.deepEqual(await sourceView(V.b),remaining)
    await assertReject(store.readTender(who(U.viewB),T.b),'42883')
    fixture.applyFile(ya(E5)); fixture.applyFile(ya(E5))
    fixture.applyFile(ya(PRICE))
    assert.doesNotMatch(fixture.sql(read(check)),/FAIL/m)
    assert.deepEqual(await sourceView(V.b),remaining)
    assert.equal((await store.readLink(who(U.viewB),L.b)).link.current,true)
  })
})
