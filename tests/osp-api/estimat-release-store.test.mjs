// Синтетическая БД и закрытая память вместо S3/EstiMat. Реальные RLS,
// транзакции и история: ни одного обращения к рабочим системам.
import { describe,it,before,after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import { ROOT,signalDbSkip,startSignalDb,uuid } from './lib/signal-db.mjs'
import { createEstimatLiveStore } from '../../server/osp-api/src/lib/estimatLiveStore.js'
import { createEstimatReleaseStore,createEstimatReleaseStorage,releaseBookOptions } from '../../server/osp-api/src/lib/estimatReleaseStore.js'
import { buildEstimatBasis } from '../../server/osp-api/src/shared/estimatLiveDiff.js'
import { createEstimatRuntime } from '../../server/osp-api/src/lib/estimatRuntime.js'
import { ESTIMAT_LIVE_SCOPES, ESTIMAT_SCHEMA_QUERY } from '../../server/osp-api/src/lib/estimatCapability.js'
import { parseInChild } from '../../server/osp-api/src/lib/supplyImport.js'
import { withWorkbookResource } from '../../server/osp-api/src/lib/workbookResource.js'
import { parseVorFileBytes } from '../../server/osp-api/src/shared/vorMaterialsSheet.js'
import * as book from '../../server/osp-api/src/shared/estimatVorBook.js'
import Fastify from '../../server/osp-api/node_modules/fastify/fastify.js'
import {installAccess} from '../../server/osp-api/src/lib/access.js'
import {createRateLimit} from '../../server/osp-api/src/lib/limits.js'
import {registerEstimatRelease} from '../../server/osp-api/src/routes/estimatRelease.js'
import {registerEstimatLive} from '../../server/osp-api/src/routes/estimatLive.js'

const MIG='20270324_estimat_releases'
const ya=n=>path.join(ROOT,'migration','yandex',n+'.sql')
const read=f=>fs.readFileSync(f,'utf8')
const check=ya(MIG+'.check'),rollback=path.join(ROOT,'migration','rollback',MIG+'_rollback.sql')
const dto=JSON.parse(read(path.join(ROOT,'integration','osp-tender','samples','content-200-regular.json'))).response.body.data
const id=n=>uuid('e7',n), q=v=>"'"+String(v).replaceAll("'","''")+"'"
const who=userId=>({userId,email:''})
const TOKEN=c=>'sha256:'+c.repeat(64)
const O={a:id(1),b:id(2)},U={admin:id(3),edit:id(4),view:id(5),foreign:id(6),contractor:id(7),blocked:id(8)}
const CP=id(9), P={a:dto.projectId,b:id(10)}
const ETAG='"fixture"',MiB=1024*1024,DAY=86400000
const sha=v=>createHash('sha256').update(v).digest('hex')
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve}}
async function waitUntil(predicate,timeout=5000){
  const end=performance.now()+timeout
  while(!await predicate()){
    if(performance.now()>=end)throw Error('Не дождались синтетической готовности')
    await pause(10)
  }
}
const skip=process.env.ESTIMAT_RELEASE_STATIC_ONLY==='1'?'только быстрые проверки':signalDbSkip
const snapshotOf=data=>{
  const b=buildEstimatBasis(data)
  return {source:{projectId:data.projectId,estimateId:data.estimateId,vorId:data.vorId,vorNo:data.vorNo,name:data.name,
    archived:data.archived,deletionMarked:data.deletionMarked},contentToken:b.contentToken,hashSchemaVersion:b.hashSchemaVersion,filters:b.filters,rows:b.rows}
}
// Эта подмена испытывает оркестрацию, а не расчёт XLSX. Ниже также реальная
// книга общего генератора, если интегрирована принятой зависимостью Э7а.
const fakeGenerator={
  ESTIMAT_VOR_GENERATOR_VERSION:'estimat-vor-1',
  createEstimatReleaseSnapshot:snapshotOf,
  estimateEstimatVorBookLoad:()=>({cells:50,textBytes:250,rows:15,estimatedExtraBytes:MiB}),
  buildEstimatVorBook:snapshot=>Buffer.from(JSON.stringify(snapshot)),
  verifyEstimatVorBook:(bytes,snapshot)=>{
    assert.deepEqual(JSON.parse(bytes),snapshot)
    return {empty:!snapshot.rows.length,publicationError:snapshot.rows.length?null:'empty'}
  },
}
function fnText(file,name) {
  const text=read(file),start=text.indexOf('CREATE OR REPLACE FUNCTION '+name+'('),end=text.indexOf('\n$$;',start)
  assert.ok(start>=0&&end>start)
  return text.slice(start,end+4)
}

describe('Э7б: быстрые проверки предела и закрытой схемы',()=>{
  it('увеличенный предел только при подтверждённом общем бюджете cgroup, включая дочерний парсер',()=>{
    const small={cells:80000,textBytes:2*MiB,rows:12500,estimatedExtraBytes:200*MiB}
    assert.equal(releaseBookOptions(small,{}).limits.maxCells,80000)
    assert.throws(()=>releaseBookOptions(small,{memoryLimit:384*MiB,rss:100*MiB,aggregateBytes:160*MiB}),{code:'source_too_large'})
    const large={cells:420043,textBytes:7*MiB,rows:60007,estimatedExtraBytes:660*MiB}
    assert.throws(()=>releaseBookOptions(large,{memoryLimit:1024*MiB,rss:100*MiB}),{code:'source_too_large'})
    assert.throws(()=>releaseBookOptions(large,{memoryLimit:Number.MAX_VALUE,rss:100*MiB,aggregateBytes:100*MiB}),{code:'source_too_large'})
    assert.throws(()=>releaseBookOptions(large,{memoryLimit:1024*MiB,rss:100*MiB,aggregateBytes:290*MiB}),{code:'source_too_large'})
    assert.equal(releaseBookOptions(large,{memoryLimit:1024*MiB,rss:100*MiB,aggregateBytes:120*MiB}).limits.maxCells,420043)
  })
  it('AWS адаптер передаёт только вычисленный ключ, транспортный MD5 и SHA-256 метаданные',async()=>{
    const key='estimat-releases/'+id(70)+'/'+id(71)+'/'+id(72)+'.xlsx'
    const bytes=Buffer.from('Тест книги'),hash=sha(bytes),commands=[]
    const storage=createEstimatReleaseStorage({bucket:'synthetic',s3:{async send(command,options){
      commands.push({input:command.input,name:command.constructor.name,options})
      if(command.constructor.name==='HeadObjectCommand')return {ContentLength:bytes.length,Metadata:{sha256:hash}}
    }}})
    const signal=new AbortController().signal
    await storage.put({key,bytes,sha256:hash,signal})
    assert.deepEqual(await storage.head({key,signal}),{size:bytes.length,sha256:hash})
    await storage.delete({key,signal})
    assert.deepEqual(commands.map(c=>c.name),['PutObjectCommand','HeadObjectCommand','DeleteObjectCommand'])
    assert.equal(commands[0].input.IfNoneMatch,'*')
    assert.equal(commands[0].input.ContentMD5,createHash('md5').update(bytes).digest('base64'))
    assert.equal(commands[0].input.Metadata.sha256,hash)
    assert.equal(commands[0].input.ContentLength,bytes.length)
    assert.equal(commands[0].options.abortSignal,signal)
    await assert.rejects(storage.delete({key:'documents/чужой.xlsx',signal}),{code:'storage_unavailable'})
  })
  it('общая FIFO снимает отменённого и просроченного ожидающего, не пускает его позже',async()=>{
    const entered=deferred(),resume=deferred()
    const first=withWorkbookResource(async()=>{entered.resolve();await resume.promise})
    await entered.promise
    try{
      const ac=new AbortController()
      const aborted=withWorkbookResource(()=>assert.fail('отменённый вошёл'),{signal:ac.signal,waitMs:1000})
      ac.abort()
      await assert.rejects(aborted,{code:'aborted'})
      await assert.rejects(withWorkbookResource(()=>assert.fail('просроченный вошёл'),{waitMs:5}),{code:'busy'})
    }finally{resume.resolve();await first}
    assert.equal(await withWorkbookResource(()=>42),42)
  })
  it('настоящий дочерний разборщик сохраняет прежний результат и таймаут',async()=>{
    const snapshot=book.createEstimatReleaseSnapshot(dto),bytes=book.buildEstimatVorBook(snapshot)
    assert.deepEqual(await parseInChild(bytes,null),parseVorFileBytes(bytes))
    assert.equal((await parseInChild(bytes,null,{timeoutMs:1})).error,'timeout')
  })
  it('миграция закрытая, проверка и backup совпадают, откат не удаляет историю и след уборки',()=>{
    assert.doesNotMatch(read(ya(MIG)),/^--\s*osp:allow/m)
    assert.match(read(ya(MIG)),/'empty', CASE WHEN r\.publication_checked THEN r\.publication_error IS NOT DISTINCT FROM 'empty'/)
    assert.equal(read(check),read(path.join(ROOT,'migration','backup','checks',MIG+'.sql')))
    assert.doesNotMatch(read(rollback).replace(/--.*$/gm,''),/DROP TABLE|DROP COLUMN|DELETE FROM|CASCADE|TRUNCATE/i)
    assert.ok(!fs.existsSync(path.join(ROOT,'supabase','migrations',MIG+'.sql')))
  })
})

describe('Э7б: PostgreSQL 17, проверка прав и атомарный выпуск', {skip},()=>{
  let fixture,db,liveStore,store,time=Date.now(),serial=100,readOnly=false,held=false,reads=0
  let putHook,headHook,afterRead,delHook,signs=0
  const files=new Map(),contents=new Map()
  const tick=(ms=1000)=>{time+=ms;return new Date(time)}
  const sql=(query,args=[])=>db.write(null,async tx=>(await tx.query(query,args)).rows)
  const one=async(query,args=[]) => (await sql(query,args))[0]
  const binding=(o,p)=>fixture.asJson(U.admin,`select osp_private.estimat_binding_set(${q(o)},${q(p)},null,null)`)
  const enabled=(o,v)=>fixture.asJson(U.admin,`select osp_private.estimat_binding_live_set(${q(o)},${v})`)
  const storage={
    async put({key,bytes,sha256}) {assert.equal(sha(bytes),sha256);files.set(key,{bytes:Buffer.from(bytes),sha256});await putHook?.(key)},
    async head({key}) {if(headHook)return headHook(key);const f=files.get(key);return {size:f.bytes.length,sha256:f.sha256}},
    async delete({key}) {await delHook?.(key);files.delete(key)},
    async sign({key,fileName,expiresIn}) {signs++;assert.ok(files.has(key));assert.equal(expiresIn,300);assert.match(fileName,/\.xlsx$/);return 'https://test.invalid/signed'},
  }
  const runtime={
    async withContent(fn,{signal}={}) {
      assert.equal(held,false,'вложенный или конкурентный полный снимок');held=true
      try{return await fn(signal??new AbortController().signal,()=>{})}finally{held=false}
    },
    async readContent(sourceVorId,opts,consume) {
      assert.equal(opts.etag,null);assert.equal(opts.deadlineMs,12000);assert.ok(opts.canStart())
      return runtime.withContent(async signal=>{
        reads++
        const data=structuredClone(contents.get(sourceVorId)),checkedAt=tick()
        if(data.contentToken!==opts.expectedToken)throw Object.assign(new Error('только безопасный код'),{code:'source_changed',contentToken:data.contentToken})
        await afterRead?.(reads,data,checkedAt)
        return consume({notModified:false,data,etag:ETAG},{checkedAt,signal})
      },opts)
    },
  }
  const makeStore=(over={})=>createEstimatReleaseStore({db,liveStore,runtime,storage,generator:fakeGenerator,now:()=>time,
    isReadOnly:()=>readOnly,intervalSec:60,memoryInfo:()=>({}),...over})
  const params=(f,over={})=>({expectedContentToken:f.data.contentToken,idempotencyKey:id(++serial),...over})
  const form=(f,opts=params(f),user=U.edit,s=store)=>s.formRelease(who(user),f.link,opts)
  const ack=(f,expected=f.data.contentToken,user=U.edit)=>store.acknowledge(who(user),f.link,{expectedContentToken:expected})
  const pointers=f=>one(`select l.ack_basis_id as ack,l.last_release_id as release,s.row_version as version
    from osp_private.estimat_vor_links l join osp_private.tender_vor_slots s on s.id=l.slot_id where l.id=$1`,[f.link])
  const allBases=f=>one('select count(*)::int n from osp_private.estimat_vor_bases where link_id=$1',[f.link])
  const releases=f=>sql('select * from osp_private.estimat_vor_releases where link_id=$1 order by seq',[f.link])
  const target=f=>({sourceVorId:f.data.vorId,projectId:f.data.projectId,estimateId:f.data.estimateId})
  const update=async(f,data,checkedAt=tick())=>{contents.set(f.data.vorId,data);await liveStore.saveContent(target(f),data,{etag:ETAG,checkedAt,intervalSec:60});f.data=data}
  async function newLink({empty=false,object=O.a,project=P.a}={}) {
    const tender=id(++serial),slot=id(++serial),link=id(++serial),source=id(++serial),start=id(++serial)
    const data={...structuredClone(dto),vorId:source,projectId:project,vorNo:1,contentToken:TOKEN('a'),priceToken:TOKEN('b'),
      name:'Синтетическая ВОР',rows:empty?[]:structuredClone(dto.rows),removed:[]}
    contents.set(source,data)
    await db.write(null,async tx=>{
      await tx.query("insert into public.tenders(id,object_id,work_description,status) values($1,$2,'Синтетический тендер','Подготовка ВОР')",[tender,object])
      await tx.query("insert into osp_private.tender_vor_slots(id,tender_id,name,created_via,created_by) values($1,$2,'Слот','tender',$3)",[slot,tender,U.edit])
      assert.equal(await liveStore.writeContent(tx,data,{etag:ETAG,checkedAt:tick(),intervalSec:60}),true)
      await tx.query(`insert into osp_private.estimat_vor_links(id,slot_id,tender_id,object_id,project_id,estimate_id,source_vor_id,
        source_vor_no,source_name,linked_by,linked_via) values($1,$2,$3,$4,$5,$6,$7,1,'История',$8,'tender')`,
      [link,slot,tender,object,data.projectId,data.estimateId,source,U.edit])
      const b=buildEstimatBasis(data)
      await tx.query(`insert into osp_private.estimat_vor_bases(id,link_id,kind,content_token,price_token,hash_schema_version,
        source_name,source_archived,source_deletion_marked,filters,rows,reviewed_by)
        values($1,$2,'start',$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11)`,
      [start,link,b.contentToken,b.priceToken,b.hashSchemaVersion,b.sourceName,b.sourceArchived,b.sourceDeletionMarked,
        JSON.stringify(b.filters),JSON.stringify(b.rows),U.edit])
      await tx.query('update osp_private.estimat_vor_links set start_basis_id=$2,ack_basis_id=$2 where id=$1',[link,start])
    })
    return {tender,slot,link,data,start}
  }
  before(async()=>{
    fixture=await startSignalDb({migrate:false})
    fixture.sql(`create table public.tenders(id uuid primary key,object_id uuid references public.objects(id) on delete set null,
      work_description text not null,status text not null,tender_type text not null default 'main',deleted_at timestamptz,
      department text not null default 'construction',public_tender_number integer,created_at timestamptz default now());
      create table public.s3_documents(id uuid primary key,owner_type text not null,owner_id uuid not null,s3_key text not null,
        file_name text not null,doc_category text,version_group_id uuid,created_at timestamptz not null default now());
      create table public.tender_supply_sources(id uuid primary key default gen_random_uuid(),tender_id uuid,s3_document_id uuid,
        prior_document_ids uuid[] default '{}',updated_at timestamptz default now());
      create table public.tender_audit_log(id uuid primary key default gen_random_uuid(),tender_id uuid not null,event_type text not null,
        old_value jsonb,new_value jsonb,description text,changed_by_name text,changed_by_role text);
      create table public.tender_counterparty_proposals(id uuid primary key default gen_random_uuid(),tender_id uuid,counterparty_id uuid,price numeric);
      do $$ declare n text; begin foreach n in array array['tenders','s3_documents','tender_supply_sources','tender_audit_log','tender_counterparty_proposals'] loop
        execute format('alter table public.%I enable row level security',n);
        execute format('alter table public.%I force row level security',n);
        execute format('create policy osp_internal on public.%I for all using ((select osp_private.bypass())) with check ((select osp_private.bypass()))',n);
      end loop; end $$;`)
    fixture.sql(fnText(path.join(ROOT,'supabase','migrations','20261010_r2ab_employee_only.sql'),'public.osp_is_employee'))
    fixture.sql("create function public.bid_access(uuid) returns text language sql stable as $$ select null::text $$")
    fixture.sql(fnText(ya('20270307_s3_document_versions'),'public.bid_vor_superseded'))
    fixture.sql(fnText(ya('20270307_s3_document_versions'),'public.s3_documents_version_guard')+
      `\ncreate trigger s3_documents_version_guard before insert or update of version_group_id,owner_type,owner_id,doc_category
      on public.s3_documents for each row when (new.version_group_id is not null) execute function public.s3_documents_version_guard();`)
    assert.match(fixture.sql(read(check)),/^FAIL/m)
    assert.match(fixture.sqlError(read(ya(MIG))).message,/требует каркаса/)
    for(const n of ['20261111_api_keys','20270319_estimat_live_vor','20270320_estimat_api_key_scope',
      '20270321_estimat_live_read','20270323_estimat_inbound_links',MIG,MIG])fixture.applyFile(ya(n))
    assert.doesNotMatch(fixture.sql(read(check)),/FAIL/)
    db=await fixture.serverDb({max:6})
    liveStore=createEstimatLiveStore({db,now:()=>time,isReadOnly:()=>readOnly})
    store=makeStore()
    fixture.sql(`insert into public.objects(id,name,address) values(${q(O.a)},'А','А'),(${q(O.b)},'Б','Б');
      insert into public.roles(key,label,object_scoped) values('admin','Администратор',false),('edit','Правка',true),('view','Просмотр',true),('contractor','Подрядчик',false);
      insert into public.role_permissions(role,section,can_view,can_edit) values('edit','tenders',true,true),('view','vors',true,false),('contractor','tenders',true,true);
      insert into public.counterparties(id,name) values(${q(CP)},'Синтетический подрядчик');
      insert into public.user_roles(user_id,role,full_name,is_approved,is_blocked,counterparty_id,object_ids) values
        (${q(U.admin)},'admin','Администратор',true,false,null,'{}'),(${q(U.edit)},'edit','Автор выпуска',true,false,null,array[${q(O.a)}]::uuid[]),
        (${q(U.view)},'view','Просмотр А',true,false,null,array[${q(O.a)}]::uuid[]),(${q(U.foreign)},'edit','Сотрудник Б',true,false,null,array[${q(O.b)}]::uuid[]),
        (${q(U.contractor)},'contractor','Подрядчик',true,false,${q(CP)},'{}'),(${q(U.blocked)},'admin','Заблокирован',false,true,null,'{}');`)
    binding(O.a,P.a);enabled(O.a,true);binding(O.b,P.b);enabled(O.b,true)
  })
  after(async()=>{await db?.close();await fixture?.stop()})

  it('ACK свежий и скопированный без цен, права, устаревание, токен, закрытие не меняют указатели',async()=>{
    const f=await newLink(),start=await pointers(f)
    await assert.rejects(ack(f,TOKEN('c')),{code:'source_changed',details:{currentContentToken:f.data.contentToken}})
    await assert.rejects(ack(f,f.data.contentToken,U.view),{code:'actor_forbidden'})
    await assert.rejects(ack(f,f.data.contentToken,U.foreign),{code:'tender_not_found'})
    tick(121000)
    await assert.rejects(ack(f),{code:'source_stale'});assert.deepEqual(await pointers(f),start)
    await update(f,f.data)
    const result=await ack(f)
    assert.equal(result.acknowledgedToken,f.data.contentToken)
    const p=await pointers(f);assert.notEqual(p.ack,start.ack);assert.equal(p.release,null);assert.equal(p.version,1)
    const b=await one('select rows,price_token,reviewed_by,kind from osp_private.estimat_vor_bases where id=$1',[p.ack])
    assert.equal(b.price_token,f.data.priceToken);assert.equal(b.reviewed_by,U.edit);assert.equal(b.kind,'ack')
    assert.doesNotMatch(JSON.stringify(b.rows),/"unitPrice"|"total"/)
    await sql("update public.tenders set status='Приостановка тендера' where id=$1",[f.tender])
    await assert.rejects(ack(f),{code:'tender_not_active'})
    assert.deepEqual(await pointers(f),p)
  })
  let initial,first,firstParams
  it('первый выпуск: два свежих чтения, точные хэши, ready и ACK одним коммитом; повтор и reuse без второго файла',async()=>{
    initial=await newLink();firstParams=params(initial)
    const n=reads;first=await form(initial,firstParams)
    assert.equal(reads,n+2);assert.equal(first.httpStatus,201);assert.equal(first.body.publicationError,null);assert.equal(first.body.targetVersion,'2')
    const [r]=await releases(initial)
    const p=await pointers(initial)
    assert.equal(p.release,r.id);assert.equal(p.ack,r.basis_id);assert.equal(r.status,'ready');assert.equal(r.publication_checked,true)
    assert.equal(r.file_sha256,sha(files.get(r.s3_key).bytes));assert.equal(r.snapshot_sha256,sha(JSON.stringify(snapshotOf(initial.data))))
    assert.equal(r.file_size,String(files.get(r.s3_key).bytes.length))
    assert.doesNotMatch(files.get(r.s3_key).bytes.toString(),/"unitPrice"|"total"|"priceToken"/)
    assert.equal((await one('select count(*)::int n from osp_private.estimat_release_orphans where release_id=$1',[r.id])).n,0)
    const meta=await liveStore.readTender(who(U.view),initial.tender)
    const link=meta.slots[0].links[0]
    assert.equal(link.lastReleaseId,r.id);assert.equal(link.acknowledgedByName,'Автор выпуска')
    assert.equal(link.releases[0].publicationChecked,true);assert.equal(link.releases[0].empty,false)
    assert.equal(link.releases[0].createdByName,'Автор выпуска')
    assert.deepEqual(await form(initial,firstParams),first);assert.equal(reads,n+2)
    const reuse=await form(initial);assert.equal(reuse.httpStatus,200);assert.equal(reuse.body.releaseId,r.id);assert.equal(reads,n+3)
    assert.deepEqual(await pointers(initial),p);assert.equal((await releases(initial)).length,1)
    await assert.rejects(form(initial,{...firstParams,batchId:id(++serial)}),{code:'idempotency_conflict'})
    assert.equal((await one('select count(*)::int n from public.s3_documents where owner_id=$1',[initial.tender])).n,0)
    const journal=await one("select old_value,new_value,description,changed_by_name from public.tender_audit_log where tender_id=$1",[initial.tender])
    assert.deepEqual(journal,{old_value:null,new_value:null,description:'Сформирован выпуск живой ВОР EstiMat',changed_by_name:'Автор выпуска'})
  })
  it('готовый ответ неизменяем, прямое удаление до TTL запрещено; replay при потерянных правах отказан',async()=>{
    await assert.rejects(sql("update osp_private.estimat_release_requests set response='{}'::jsonb where actor_id=$1 and idempotency_key=$2",
      [U.edit,firstParams.idempotencyKey]),{code:'23514'})
    await assert.rejects(sql('delete from osp_private.estimat_release_requests where actor_id=$1 and idempotency_key=$2',
      [U.edit,firstParams.idempotencyKey]),{code:'23514'})
    const saved=await one('select expires_at,lease_until from osp_private.estimat_release_requests where actor_id=$1 and idempotency_key=$2',
      [U.edit,firstParams.idempotencyKey])
    assert.equal(saved.lease_until,null);assert.ok(saved.expires_at.getTime()>=Date.now()+DAY-60000)
    await sql('update public.user_roles set object_ids=array[$2]::uuid[] where user_id=$1',[U.edit,O.b])
    try{await assert.rejects(form(initial,firstParams),{code:'tender_not_found'})}
    finally{await sql('update public.user_roles set object_ids=array[$2]::uuid[] where user_id=$1',[U.edit,O.a])}
    assert.deepEqual(await form(initial,firstParams),first)
  })
  it('reversion: новый выпуск другого токена, затем прежний ready без дубля; указатель не равен max seq',async()=>{
    const old=initial.data
    await update(initial,{...old,contentToken:TOKEN('c')})
    const second=await form(initial);assert.equal(second.httpStatus,201);assert.equal(second.body.seq,2)
    await update(initial,old)
    const reused=await form(initial);assert.equal(reused.httpStatus,200);assert.equal(reused.body.releaseId,first.body.releaseId)
    assert.equal((await pointers(initial)).release,first.body.releaseId)
    assert.equal((await releases(initial)).length,2)
    const meta=await liveStore.readTender(who(U.view),initial.tender)
    assert.equal(meta.slots[0].links[0].lastReleaseId,first.body.releaseId)
    assert.equal(meta.slots[0].links[0].releases[0].releaseId,second.body.releaseId)
  })
  it('pending одного ключа и глобальная работа: повтор ready доступен, другой ключ получает безопасный busy',async()=>{
    const f=await newLink(),opts=params(f),entered=deferred(),resume=deferred()
    putHook=async()=>{entered.resolve();await resume.promise}
    const running=form(f,opts)
    try {
      await entered.promise
      await assert.rejects(form(f,opts),{code:'idempotency_in_progress'})
      await assert.rejects(form(f),{code:'release_busy'})
      assert.deepEqual(await form(initial,firstParams),first)
    } finally {resume.resolve();putHook=null}
    assert.equal((await running).httpStatus,201)
  })
  it('изменение между чтениями: pending failed, ACK/lastRelease и базисы прежние; ошибка HEAD аналогично',async()=>{
    const f=await newLink(),before=await pointers(f),count=await allBases(f)
    putHook=()=>contents.set(f.data.vorId,{...f.data,contentToken:TOKEN('c')})
    try{await assert.rejects(form(f),{code:'source_changed',details:{currentContentToken:TOKEN('c')}})}finally{putHook=null}
    assert.deepEqual(await pointers(f),before);assert.deepEqual(await allBases(f),count);assert.equal((await releases(f))[0].status,'failed')
    contents.set(f.data.vorId,f.data);headHook=()=>({size:1,sha256:'неверный'})
    try{await assert.rejects(form(f),{code:'storage_unavailable'})}finally{headHook=null}
    assert.deepEqual(await pointers(f),before);assert.equal((await releases(f))[1].status,'failed')
  })
  it('новый победитель кэша: тот же токен подтверждается, другой токен не перезаписывается',async()=>{
    const f=await newLink()
    let base=reads
    afterRead=async(n,data)=>{if(n===base+2)await liveStore.saveContent(target(f),{...data,priceToken:TOKEN('e')},{etag:ETAG,checkedAt:tick(),intervalSec:60})}
    try{assert.equal((await form(f)).httpStatus,201)}finally{afterRead=null}
    const old=await pointers(f)
    await update(f,{...f.data,contentToken:TOKEN('c')})
    base=reads
    afterRead=async(n,data)=>{if(n===base+2)await liveStore.saveContent(target(f),{...data,contentToken:TOKEN('d')},{etag:ETAG,checkedAt:tick(),intervalSec:60})}
    try{await assert.rejects(form(f),{code:'source_changed',details:{currentContentToken:TOKEN('d')}})}finally{afterRead=null}
    assert.deepEqual(await pointers(f),old)
    assert.equal((await one('select content_token from osp_private.estimat_live_sources where source_vor_id=$1',[f.data.vorId])).content_token,TOKEN('d'))
  })
  it('барьер на последнем UPDATE и отказ аудита откатывают ready, базис, ACK, запись done',async()=>{
    const f=await newLink(),start=await pointers(f)
    const wrapped={...db,write:(w,fn,opts)=>db.write(w,tx=>fn({...tx,query:async(s,args)=>{
      const result=await tx.query(s,args)
      if(s.includes('set release_id=$4,lease_until=null,http_status='))readOnly=true
      return result
    }}),opts)}
    const alternate=makeStore({db:wrapped})
    try{await assert.rejects(form(f,params(f),U.edit,alternate),{code:'integration_disabled'})}finally{readOnly=false}
    assert.deepEqual(await pointers(f),start);assert.equal((await allBases(f)).n,1)
    assert.equal((await releases(f))[0].status,'pending') // блокировка записи не даёт помечать failed
    // Другой слот: отказ самого SQL аудита.
    const g=await newLink(),gStart=await pointers(g)
    const badDb={...db,write:(w,fn,opts)=>db.write(w,tx=>fn({...tx,query:(s,args)=>{
      if(s.includes('insert into public.tender_audit_log'))throw Error('синтетический отказ аудита')
      return tx.query(s,args)
    }}),opts)}
    await assert.rejects(form(g,params(g),U.edit,makeStore({db:badDb})),{code:'estimat_unavailable'})
    assert.deepEqual(await pointers(g),gStart);assert.equal((await allBases(g)).n,1);assert.equal((await releases(g))[0].status,'failed')
  })
  it('переход статуса и версии после PUT, закрытие через актуальную проверку; прежний состав не принят',async()=>{
    const f=await newLink(),old=await pointers(f)
    putHook=()=>sql("update public.tenders set status='Приостановка тендера' where id=$1",[f.tender])
    try{await assert.rejects(form(f),{code:'tender_not_active'})}finally{putHook=null}
    assert.deepEqual(await pointers(f),old)
    await sql("update public.tenders set status='Подготовка ВОР' where id=$1",[f.tender])
    putHook=()=>sql('update osp_private.tender_vor_slots set row_version=row_version+1 where id=$1',[f.slot])
    try{await assert.rejects(form(f),{code:'target_version_conflict'})}finally{putHook=null}
    assert.equal((await pointers(f)).ack,old.ack);assert.equal((await pointers(f)).release,null)
  })
  it('пустой архив и отказ совместимости постоянны, скачивание только готового выпуска по двум охватам',async()=>{
    const f=await newLink({empty:true}),res=await form(f)
    assert.equal(res.body.empty,true);assert.equal(res.body.publicationError,'empty')
    const r=(await releases(f))[0]
    assert.equal(r.publication_error,'empty')
    await assert.rejects(sql("update osp_private.estimat_vor_releases set publication_error=null where id=$1",[r.id]),{code:'23514'})
    await assert.rejects(sql("update osp_private.estimat_vor_releases set published_at=now(),published_by=$2,s3_document_id=$3 where id=$1",[r.id,U.edit,id(++serial)]),{code:'23514'})
    assert.deepEqual(await store.downloadRelease(who(U.view),r.id),{presigned_url:'https://test.invalid/signed',expires_in:300,file_name:'ВОР — выпуск 1.xlsx'})
    const beforeSigns=signs,pending=id(++serial)
    await sql(`insert into osp_private.estimat_vor_releases(id,slot_id,link_id,seq,content_token,generator_version,created_by)
      values($1,$2,$3,2,$4,'тест',$5)`,[pending,f.slot,f.link,f.data.contentToken,U.edit])
    let missing
    try{await store.downloadRelease(who(U.view),id(++serial))}catch(err){missing={code:err.code,status:err.status,message:err.message}}
    assert.deepEqual(missing,{code:'release_not_found',status:404,message:'Готовый выпуск не найден'})
    for(const [user,releaseId] of [[U.view,pending],[U.foreign,pending],[U.foreign,r.id]]) {
      await assert.rejects(store.downloadRelease(who(user),releaseId),err=>{assert.deepEqual({code:err.code,status:err.status,message:err.message},missing);return true})
    }
    assert.equal(signs,beforeSigns)
    await assert.rejects(store.downloadRelease(who(U.foreign),r.id),{code:'release_not_found'})
    await assert.rejects(store.downloadRelease(who(U.contractor),r.id),{code:'forbidden'})
    await assert.rejects(store.downloadRelease(who(U.blocked),r.id),{code:'forbidden'})
    await sql('update public.tenders set object_id=$2 where id=$1',[f.tender,O.b])
    await assert.rejects(store.downloadRelease(who(U.foreign),r.id),{code:'release_not_found'})
    await assert.rejects(store.downloadRelease(who(U.edit),r.id),{code:'release_not_found'})
    assert.equal((await store.downloadRelease(who(U.admin),r.id)).expires_in,300)
    assert.equal(fixture.as(U.view,'select count(*) from osp_private.estimat_release_requests').split('\n').at(0),'0')
    assert.equal(fixture.as(U.view,'select count(*) from osp_private.estimat_release_orphans').split('\n').at(0),'0')
  })
  it('непустая архивная книга с постоянным отказом совместимости не допускает публикацию',async()=>{
    const f=await newLink()
    const g={...fakeGenerator,verifyEstimatVorBook:()=>({empty:false,publicationError:'too_many'})}
    const result=await form(f,params(f),U.edit,makeStore({generator:g}))
    assert.equal(result.body.publicationError,'too_many');assert.equal(result.body.empty,false)
    const [r]=await releases(f)
    assert.equal(r.publication_checked,true);assert.equal(r.publication_error,'too_many')
    await assert.rejects(sql("update osp_private.estimat_vor_releases set publication_error=null where id=$1",[r.id]),{code:'23514'})
    assert.equal((await store.downloadRelease(who(U.view),r.id)).expires_in,300)
  })
  it('ресурсный отказ до XLSX, PUT и базиса; повтор ключа после сбоя допустим',async()=>{
    const f=await newLink(),opts=params(f),old=await pointers(f)
    let called=0
    const g={...fakeGenerator,estimateEstimatVorBookLoad:()=>({cells:90000,textBytes:MiB,rows:1000,estimatedExtraBytes:150*MiB}),
      buildEstimatVorBook:()=>{called++;throw Error('не должен строить')}}
    const size=files.size
    await assert.rejects(form(f,opts,U.edit,makeStore({generator:g})),{code:'source_too_large'})
    assert.equal(called,0);assert.equal(files.size,size);assert.deepEqual(await pointers(f),old);assert.equal((await releases(f))[0].status,'failed')
    assert.equal((await form(f,opts)).httpStatus,201)
  })
  it('реальный runtime rate=1: добровольное ожидание вне 12-секундного FIFO, ровно два свежих GET',async()=>{
    const f=await newLink(),requests=[],limiterWaits=[],pacing=[]
    let discovery=true,budgetProbe=false,lowBudget=false
    const specSha='a'.repeat(64),response=(data,headers={})=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json',...headers}})
    const actual=createEstimatRuntime({
      db:{read:async(_who,fn)=>fn({query:async(query)=>{assert.equal(query,ESTIMAT_SCHEMA_QUERY);return{rows:[{ready:true,liveReady:true}]}}})},
      config:{live:true,liveRatePerMinute:1,baseUrl:'https://estimat.example.invalid',token:'estm_example.synthetic-release-key',timeoutMs:10_000},
      deps:{now:()=>time,estimatClient:{
        sleep:async ms=>{if(budgetProbe)lowBudget=true;else if(!discovery){limiterWaits.push(ms);assert.ok(ms<=12_000,'12-секундный expected GET не ждёт минуту')};tick(ms)},
        fetch:async(url,opts)=>{
          const u=new URL(url)
          if(u.pathname.endsWith('/capabilities'))return response({data:{role:'engineer',scopes:ESTIMAT_LIVE_SCOPES,projectId:null,expiresAt:null,apiVersion:'1.32.0',contractSha256:specSha}})
          if(u.pathname.endsWith('/openapi.json'))return response({info:{version:'1.32.0'},paths:{'/vors/{vorId}/content':{get:{}}}},{'x-contract-sha256':specSha,etag:'"spec"'})
          assert.ok(u.pathname.endsWith('/content'))
          assert.equal(u.searchParams.get('expectedToken'),f.data.contentToken)
          assert.ok(!opts.headers['if-none-match'])
          requests.push(time)
          return response({data:f.data},{etag:ETAG,'x-contract-sha256':specSha})
        },
      }},
    })
    try{
      await actual.capability.refresh();assert.equal(actual.capability.active(),true)
      discovery=false;tick(60_000) // общий ограничитель после проверки спецификации свободен
      const paced=makeStore({runtime:actual,sleep:async(ms,signal)=>{assert.equal(signal.aborted,false);pacing.push(ms);tick(ms)}})
      const result=await form(f,params(f),U.edit,paced)
      assert.equal(result.httpStatus,201)
      assert.equal(requests.length,2);assert.ok(requests[1]-requests[0]>=60_000)
      assert.equal(pacing.length,1);assert.ok(pacing[0]>0&&pacing[0]<=60_000)
      assert.deepEqual(limiterWaits,[])
      // Следующий GET успевает в виртуальные часы лимитера, но между
      // постановкой в очередь и onRequest заканчивается память. Транспорт
      // не должен маскировать именно собственный отказ и выполнять fetch.
      budgetProbe=true
      const before=await pointers(f)
      const limited=makeStore({runtime:actual,memoryInfo:()=>({memoryLimit:1024*MiB,rss:100*MiB,aggregateBytes:(lowBudget?900:100)*MiB})})
      await assert.rejects(form(f,params(f),U.edit,limited),{code:'source_too_large',status:413})
      assert.equal(lowBudget,true);assert.equal(requests.length,2)
      assert.deepEqual(await pointers(f),before)
    }finally{await actual.stop()}
  })
  it('активный настоящий дочерний процесс удерживает очередь выпуска; второй разбор ждёт до финального COMMIT',async()=>{
    const f=await newLink(),opts=params(f),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'estimat-worker-'))
    const child=path.join(tmp,'child.mjs')
    fs.writeFileSync(child,`import fs from 'node:fs'
      process.on('message',({saved})=>{
        fs.writeFileSync(saved.start,String(process.pid))
        const timer=setInterval(()=>{if(fs.existsSync(saved.resume)){clearInterval(timer);process.send({positions:[]})}},5)
      })`)
    const filesFor=n=>({start:path.join(tmp,'start'+n),resume:path.join(tmp,'resume'+n)})
    const oneChild=filesFor(1),twoChild=filesFor(2)
    const started=deferred(),released=deferred()
    let a,b,r
    const n=reads
    try {
      a=parseInChild(Buffer.from('тест'),oneChild,{childFile:child,timeoutMs:10000})
      await waitUntil(()=>fs.existsSync(oneChild.start))
      putHook=async()=>{started.resolve();await released.promise}
      r=form(f,opts)
      await waitUntil(async()=>Boolean(await one('select idempotency_key from osp_private.estimat_release_requests where actor_id=$1 and idempotency_key=$2',[U.edit,opts.idempotencyKey])))
      await pause(30)
      assert.equal(reads,n,'первый GET ещё не начался')
      b=parseInChild(Buffer.from('тест'),twoChild,{childFile:child,timeoutMs:10000})
      fs.writeFileSync(oneChild.resume,'да')
      assert.deepEqual(await a,{positions:[]})
      await Promise.race([started.promise,r.then(()=>assert.fail('выпуск завершился прежде PUT'))])
      assert.equal(reads,n+1);assert.equal(fs.existsSync(twoChild.start),false)
      released.resolve()
      assert.equal((await r).httpStatus,201)
      await waitUntil(()=>fs.existsSync(twoChild.start))
      assert.equal(reads,n+2)
      fs.writeFileSync(twoChild.resume,'да')
      assert.deepEqual(await b,{positions:[]})
    }finally{
      putHook=null;released.resolve()
      for(const child of [oneChild,twoChild])fs.writeFileSync(child.resume,'да')
      await Promise.allSettled([a,b,r])
      fs.rmSync(tmp,{recursive:true,force:true})
    }
  })
  it('после writer резервируем реальную стоимость verify, а после HEAD — полный новый DTO',async()=>{
    const f=await newLink(),old=await pointers(f)
    let phase='before',verified=0
    const memoryInfo=()=>({memoryLimit:1024*MiB,rss:100*MiB,aggregateBytes:(phase==='afterWriter'?850:phase==='afterHead'?800:100)*MiB})
    const g={...fakeGenerator,estimateEstimatVorBookLoad:()=>({cells:50,textBytes:250,rows:15,estimatedExtraBytes:96*MiB}),
      buildEstimatVorBook:snapshot=>{const bytes=fakeGenerator.buildEstimatVorBook(snapshot);phase='afterWriter';return bytes},
      verifyEstimatVorBook:(...args)=>{verified++;return fakeGenerator.verifyEstimatVorBook(...args)}}
    const n=files.size
    await assert.rejects(form(f,params(f),U.edit,makeStore({generator:g,memoryInfo})),{code:'source_too_large'})
    assert.equal(verified,0);assert.equal(files.size,n);assert.deepEqual(await pointers(f),old)
    phase='before'
    const before=reads
    headHook=key=>{phase='afterHead';const f=files.get(key);return{size:f.bytes.length,sha256:f.sha256}}
    try{await assert.rejects(form(f,params(f),U.edit,makeStore({memoryInfo})),{code:'source_too_large'})}finally{headHook=null}
    assert.equal(reads,before+1,'нет второго HTTP при недостатке бюджета')
    assert.deepEqual(await pointers(f),old);assert.ok((await releases(f)).every(r=>r.status==='failed'))
  })
  it('синхронный writer исчерпал монотонный срок до таймера: ни verify, ни PUT, ни нового базиса',async()=>{
    const f=await newLink(),old=await pointers(f),oldBases=await allBases(f),before=reads,n=files.size
    let built=0,verified=0
    const deadlineAt=performance.now()+1000
    const g={...fakeGenerator,
      buildEstimatVorBook:snapshot=>{built++;const bytes=fakeGenerator.buildEstimatVorBook(snapshot)
        // Синхронная работа не даёт таймеру AbortSignal выполнить callback.
        while(performance.now()<=deadlineAt){} // только короткая синтетическая модель
        return bytes},
      verifyEstimatVorBook:(...args)=>{verified++;return fakeGenerator.verifyEstimatVorBook(...args)}}
    const shortRuntime={...runtime,readContent:(id,opt,consume)=>{
      assert.ok(opt.deadlineMs>0&&opt.deadlineMs<=1000)
      // Синтетический ответ приходит сразу; обычный fixture проверяет 12 с.
      return runtime.readContent(id,{...opt,deadlineMs:12000},consume)
    }}
    const s=makeStore({generator:g,runtime:shortRuntime})
    await assert.rejects(form(f,params(f,{deadlineAt}),U.edit,s),{code:'integration_disabled'})
    await s.idle()
    assert.equal(built,1);assert.equal(verified,0);assert.equal(files.size,n);assert.equal(reads,before+1)
    assert.deepEqual(await pointers(f),old);assert.deepEqual(await allBases(f),oldBases)
    assert.ok((await releases(f)).every(r=>r.status==='failed'))
  })
  it('отмена клиента после PUT освобождает собственную аренду сразу, повтор с тем же ключом готовит новый выпуск',async()=>{
    const f=await newLink(),opts=params(f),old=await pointers(f),ac=new AbortController()
    putHook=()=>ac.abort()
    try{await assert.rejects(form(f,{...opts,signal:ac.signal}),{code:'integration_disabled'})}finally{putHook=null}
    assert.deepEqual(await pointers(f),old)
    const [failed]=await releases(f)
    assert.equal(failed.status,'failed');assert.ok(files.has(failed.s3_key))
    const lease=await one('select lease_until from osp_private.estimat_release_requests where actor_id=$1 and idempotency_key=$2',[U.edit,opts.idempotencyKey])
    assert.ok(lease.lease_until.getTime()<=time)
    const retry=await form(f,opts)
    assert.equal(retry.httpStatus,201);assert.notEqual(retry.body.releaseId,failed.id)
    assert.equal((await pointers(f)).release,retry.body.releaseId)
  })
  it('уборка не удаляет ready, повторяет поздний PUT, переживает физическое удаление тендера',async()=>{
    const f=await newLink(),opts=params(f)
    putHook=()=>sql('delete from public.tenders where id=$1',[f.tender])
    try{await assert.rejects(form(f,opts),{code:'tender_not_found'})}finally{putHook=null}
    const [orphan]=await sql('select * from osp_private.estimat_release_orphans where tender_id=$1',[f.tender])
    assert.ok(orphan&&files.has(orphan.s3_key))
    const archived=files.get(orphan.s3_key)
    const [ready]=(await releases(initial)).filter(r=>r.id===first.body.releaseId)
    tick(2*3600000)
    const done=await store.cleanupReleaseObjects()
    assert.ok(done.deleted>0)
    assert.equal(files.has(orphan.s3_key),false);assert.ok(files.has(ready.s3_key))
    files.set(orphan.s3_key,archived) // поздний PUT после неоднозначного результата
    tick(DAY+1000)
    await store.cleanupReleaseObjects()
    assert.equal(files.has(orphan.s3_key),false);assert.ok(files.has(ready.s3_key))
    // Сбой удаления сохраняет запись. После семи суток успех завершает её.
    files.set(orphan.s3_key,archived);tick(7*DAY);delHook=()=>{throw Error('синтетический отказ удаления')}
    try{await store.cleanupReleaseObjects()}finally{delHook=null}
    assert.ok(files.has(orphan.s3_key));tick(6*60_000)
    await store.cleanupReleaseObjects()
    assert.equal(files.has(orphan.s3_key),false)
    assert.equal((await one('select count(*)::int n from osp_private.estimat_release_orphans where release_id=$1',[orphan.release_id])).n,0)
    assert.ok(files.has(ready.s3_key))
  })
  it('реальная книга Э7а: проверка Excel и канонический SHA восстановленного из JSONB базиса, цены отсутствуют',async()=>{
    const g=await import('../../server/osp-api/src/shared/estimatVorBook.js')
    const XLSX=await import('xlsx')
    const f=await newLink(),data=structuredClone(f.data)
    for(const row of data.rows) {
      row.unitPrice=1234567.6789;row.total=8765432.9876
      for(const mat of row.materials){mat.unitPrice=1234567.6789;mat.total=8765432.9876}
    }
    await update(f,data)
    const result=await form(f,params(f),U.edit,makeStore({generator:undefined}))
    assert.equal(result.httpStatus,201)
    const [r]=await releases(f)
    const b=await one(`select content_token as "contentToken",price_token as "priceToken",hash_schema_version as "hashSchemaVersion",
      source_name as "sourceName",source_archived as "sourceArchived",source_deletion_marked as "sourceDeletionMarked",
      filters,rows from osp_private.estimat_vor_bases where id=$1`,[r.basis_id])
    const snapshot=g.releaseSnapshotFromBasis(b,{projectId:f.data.projectId,estimateId:f.data.estimateId,sourceVorId:f.data.vorId,sourceVorNo:f.data.vorNo})
    assert.equal(sha(JSON.stringify(snapshot)),r.snapshot_sha256)
    const bytes=files.get(r.s3_key).bytes
    assert.equal(sha(bytes),r.file_sha256)
    const verified=g.verifyEstimatVorBook(bytes,snapshot)
    assert.equal(result.body.publicationError,verified.publicationError)
    const wb=XLSX.read(bytes,{type:'buffer'})
    const values=Object.values(wb.Sheets).flatMap(ws=>Object.entries(ws).filter(([k])=>!k.startsWith('!')).map(([,c])=>c.v))
    assert.ok(!values.includes(1234567.6789)&&!values.includes(8765432.9876))
    assert.doesNotMatch(JSON.stringify(snapshot),/"priceToken"|"unitPrice"|"total"/)
  })
  it('rollback сохраняет готовые выпуск и проверку публикации; повтор миграции восстанавливает метаданные',async()=>{
    const old=await releases(initial)
    fixture.sql(read(rollback));assert.match(fixture.sql(read(check)),/FAIL/)
    assert.deepEqual(await releases(initial),old)
    fixture.applyFile(ya(MIG));assert.doesNotMatch(fixture.sql(read(check)),/FAIL/)
    assert.deepEqual(await releases(initial),old)
  })
  it('Э7c: живые HTTP ACK, форма/replay/скачивание и лента SQL26 с реальными правами и keyset',async()=>{
    const notificationMigration='20270326_estimat_notifications',notificationCheck=ya(notificationMigration+'.check')
    assert.equal(read(notificationCheck),read(path.join(ROOT,'migration','backup','checks',notificationMigration+'.sql')))
    assert.match(fixture.sql(read(notificationCheck)),/FAIL/)
    fixture.applyFile(ya('20270322_estimat_price_access'))
    fixture.applyFile(ya(notificationMigration));fixture.applyFile(ya(notificationMigration))
    assert.doesNotMatch(fixture.sql(read(notificationCheck)),/FAIL/)
    const restricted=id(++serial),none=id(++serial)
    fixture.sql(`insert into public.roles(key,label,object_scoped) values('vors_edit','ВОР',true),('none','Без прав',true);
      insert into public.role_permissions(role,section,can_view,can_edit) values('vors_edit','vors',true,true);
      insert into public.user_roles(user_id,role,full_name,is_approved,is_blocked,object_ids) values
      (${q(restricted)},'vors_edit','Редактор ВОР',true,false,array[${q(O.a)}]::uuid[]),
      (${q(none)},'none','Без прав',true,false,array[${q(O.a)}]::uuid[]);`)
    time=Date.now()-5000
    const f=await newLink(),foreign=await newLink({object:O.b,project:P.b}),empty=await newLink({empty:true})
    const requests=[],hash='a'.repeat(64)
    const realRuntime=createEstimatRuntime({db,config:{live:true,token:'estm_example.synthetic-release-http',baseUrl:'https://fixture.invalid',liveIntervalSec:60},deps:{now:()=>time,estimatClient:{sleep:async ms=>{time+=ms},fetch:async(url)=>{
      const u=new URL(url);requests.push(u.pathname)
      const reply=(data,headers={})=>new Response(JSON.stringify(data),{headers})
      if(u.pathname.endsWith('/capabilities'))return reply({data:{role:'engineer',scopes:ESTIMAT_LIVE_SCOPES,projectId:null,expiresAt:null,apiVersion:'1.32.0',contractSha256:hash}})
      if(u.pathname.endsWith('/openapi.json'))return reply({info:{version:'1.32.0'},paths:{'/vors/{id}/content':{get:{}}}},{'x-contract-sha256':hash})
      const data=contents.get(u.pathname.split('/').at(-2));assert.ok(data);assert.equal(u.searchParams.get('expectedToken'),data.contentToken)
      return reply({data},{etag:ETAG})
    }}}})
    realRuntime.release=makeStore({runtime:realRuntime})
    realRuntime.store=liveStore
    let storageReady=true
    realRuntime.releaseStorageReady=()=>storageReady
    const app=Fastify({logger:false}),allowed=[...Object.values(U),restricted,none]
    installAccess(app,{authenticate:async(req,reply)=>{
      const uid=req.headers.authorization?.slice(7)
      if(!uid||!allowed.includes(uid)){reply.code(401).send({error:'Нет входа'});return null}
      return{user:{id:uid},who:who(uid)}
    },userStatus:{get:async uid=>one('select role,is_approved,is_blocked,counterparty_id from public.user_roles where user_id=$1',[uid])},openRoutes:[],
    limiters:{estimatRelease:createRateLimit({max:99,windowMs:60_000}),estimatRefresh:createRateLimit({max:99,windowMs:60_000})}})
    registerEstimatRelease(app,{estimat:realRuntime,db,isReadOnly:()=>readOnly,now:()=>time})
    registerEstimatLive(app,{estimat:realRuntime,isReadOnly:()=>readOnly,now:()=>time})
    const req=(method,url,payload,user=restricted,key=id(++serial))=>app.inject({method,url,headers:{authorization:'Bearer '+user,'idempotency-key':key},...(payload===undefined?{}:{payload})})
    const ackUrl=x=>'/api/estimat/links/'+x.link+'/acknowledge',formUrl=x=>'/api/estimat/links/'+x.link+'/releases'
    const body=x=>({expectedContentToken:x.data.contentToken}),notify='/api/estimat/notifications'
    try{
      await app.ready();await realRuntime.capability.refresh()
      assert.equal(realRuntime.capability.active(),true);assert.equal(realRuntime.capability.releaseSchemaReady(),true);assert.equal(realRuntime.capability.notificationsSchemaReady(),true)
      storageReady=false
      const a=await req('POST',ackUrl(f),body(f));assert.equal(a.statusCode,200,a.body);assert.equal(a.json().acknowledgedToken,f.data.contentToken)
      assert.equal((await req('POST',formUrl(f),body(f))).json().code,'storage_unavailable')
      assert.equal(requests.filter(p=>p.endsWith('/content')).length,0)
      storageReady=true
      const key=id(++serial),r=await req('POST',formUrl(f),body(f),restricted,key)
      assert.equal(r.statusCode,201,r.body);assert.equal(requests.filter(p=>p.endsWith('/content')).length,2)
      const release=r.json(),replay=await req('POST',formUrl(f),body(f),restricted,key)
      assert.equal(replay.statusCode,201,replay.body);assert.deepEqual(replay.json(),release)
      assert.equal(requests.filter(p=>p.endsWith('/content')).length,2)
      // Уже подтверждённый запрос читается без записи, даже если ключ, S3
      // и live недоступны. Тот же actor всё равно проверяется по обоим охватам.
      const beforeReplay=await one('select count(*)::int n from osp_private.estimat_release_requests')
      storageReady=false;readOnly=true;realRuntime.config.live=false
      const disabledReplay=await req('POST',formUrl(f),body(f),restricted,key)
      assert.equal(disabledReplay.statusCode,201,disabledReplay.body);assert.deepEqual(disabledReplay.json(),release)
      const conflict=await req('POST',formUrl(f),{expectedContentToken:TOKEN('e')},restricted,key)
      assert.equal(conflict.statusCode,409,conflict.body);assert.equal(conflict.json().code,'idempotency_conflict')
      assert.equal((await req('POST',formUrl(f),body(f))).statusCode,503)
      await sql('update public.user_roles set object_ids=$2::uuid[] where user_id=$1',[restricted,[O.b]])
      try{const denied=await req('POST',formUrl(f),body(f),restricted,key);assert.equal(denied.statusCode,404,denied.body)}
      finally{await sql('update public.user_roles set object_ids=$2::uuid[] where user_id=$1',[restricted,[O.a]])}
      assert.deepEqual(await one('select count(*)::int n from osp_private.estimat_release_requests'),beforeReplay)
      assert.equal(requests.filter(p=>p.endsWith('/content')).length,2)
      storageReady=true;readOnly=false;realRuntime.config.live=true
      const reuse=await req('POST',formUrl(f),body(f));assert.equal(reuse.statusCode,200,reuse.body);assert.equal(reuse.json().releaseId,release.releaseId)
      assert.doesNotMatch(r.body,/priceToken|unitPrice|s3Key|snapshotSha256/)
      const dl='/api/estimat/releases/'+release.releaseId+'/download',down=await req('GET',dl,undefined,U.view)
      assert.equal(down.statusCode,200,down.body);assert.equal(down.json().expires_in,300)
      assert.equal((await req('GET',dl,undefined,U.foreign)).statusCode,404)
      assert.equal((await req('GET',dl,undefined,U.contractor)).statusCode,403)
      assert.equal((await req('POST',formUrl(f),body(f),U.view)).statusCode,403)
      assert.equal((await req('POST',formUrl(foreign),body(foreign))).statusCode,404)
      const summary=await req('GET','/api/estimat/tenders/'+f.tender+'/live',undefined,U.view)
      assert.equal(summary.statusCode,200,summary.body)
      const link=summary.json().slots[0].links[0]
      assert.equal(link.lastReleaseId,release.releaseId);assert.equal(link.acknowledgedByName,'Редактор ВОР');assert.equal(link.releases[0].createdByName,'Редактор ВОР')
      assert.equal(link.releases[0].publicationChecked,true);assert.equal(link.releases[0].empty,false)
      assert.doesNotMatch(summary.body,/unitPrice|priceToken|s3Key/)
      await sql('update osp_private.estimat_live_sources set force_full=true where source_vor_id=$1',[f.data.vorId])
      try{
        const forced=(await req('GET','/api/estimat/tenders/'+f.tender+'/live',undefined,U.view)).json().slots[0].links[0]
        assert.equal(forced.fresh,false);assert.equal(forced.actuality,'unknown');assert.equal(forced.source.forceFull,undefined)
        const refused=await req('POST',ackUrl(f),body(f));assert.equal(refused.statusCode,409,refused.body);assert.equal(refused.json().code,'source_stale')
      }finally{await sql('update osp_private.estimat_live_sources set force_full=false where source_vor_id=$1',[f.data.vorId])}
      readOnly=true;assert.equal((await req('POST',ackUrl(f),body(f))).statusCode,503);assert.equal((await req('GET',dl)).statusCode,200);readOnly=false
      realRuntime.config.live=false;assert.equal((await req('GET',dl)).statusCode,200);assert.equal((await req('POST',formUrl(f),body(f))).statusCode,503);realRuntime.config.live=true
      const er=await req('POST',formUrl(empty),body(empty));assert.equal(er.statusCode,201,er.body);assert.equal(er.json().empty,true);assert.equal(er.json().publicationError,'empty')
      await sql("update public.tenders set status='Приостановка тендера' where id=$1",[f.tender])
      assert.equal((await req('POST',ackUrl(f),body(f))).json().code,'tender_not_active')

      // Время выдачи соединения и блокировки входит в короткий HTTP срок,
      // а не только во внешний запрос. Никакого позднего ACK/мутации.
      const bounded=await newLink(),oneDb=await fixture.serverDb({max:1})
      const shortStore=makeStore({db:oneDb,runtime:realRuntime})
      const shortApp=Fastify({logger:false})
      installAccess(shortApp,{authenticate:async()=>({user:{id:restricted},who:who(restricted)}),userStatus:{get:async()=>({role:'vors_edit',is_approved:true,is_blocked:false,counterparty_id:null})},openRoutes:[],limiters:{estimatRelease:createRateLimit({max:30,windowMs:60_000})}})
      registerEstimatRelease(shortApp,{estimat:{...realRuntime,release:shortStore},db:oneDb,isReadOnly:()=>readOnly,now:()=>time,operationMs:250})
      await shortApp.ready()
      const heldPool=deferred(),freePool=deferred(),poolOwner=oneDb.read(null,async()=>{heldPool.resolve();await freePool.promise})
      const signBefore=signs
      try{
        await heldPool.promise;const begin=performance.now()
        const timed=await shortApp.inject({method:'GET',url:dl});assert.equal(timed.statusCode,503,timed.body);assert.ok(performance.now()-begin<1200)
      }finally{freePool.resolve();await poolOwner}
      assert.equal(signs,signBefore,'после поздней выдачи pool подписания нет')
      const pointerBefore=await pointers(bounded),basesBefore=await allBases(bounded),locked=deferred(),unlock=deferred()
      const owner=db.write(null,async tx=>{await tx.query('select id from osp_private.estimat_vor_links where id=$1 for update',[bounded.link]);locked.resolve();await unlock.promise})
      try{
        await locked.promise;const begin=performance.now()
        const timed=await shortApp.inject({method:'POST',url:ackUrl(bounded),payload:body(bounded)})
        assert.equal(timed.statusCode,503,timed.body);assert.ok(performance.now()-begin<1200)
      }finally{unlock.resolve();await owner;await shortApp.close()}
      assert.deepEqual(await pointers(bounded),pointerBefore);assert.deepEqual(await allBases(bounded),basesBefore)

      // Реальный HTTP-клиент оборвал соединение, пока ACK ждёт SQL lock.
      const disconnectApp=Fastify({logger:false})
      installAccess(disconnectApp,{authenticate:async()=>({user:{id:restricted},who:who(restricted)}),userStatus:{get:async()=>({role:'vors_edit',is_approved:true,is_blocked:false,counterparty_id:null})},openRoutes:[],limiters:{estimatRelease:createRateLimit({max:30,windowMs:60_000})}})
      registerEstimatRelease(disconnectApp,{estimat:realRuntime,db,isReadOnly:()=>readOnly,now:()=>time,operationMs:5000})
      await disconnectApp.listen({host:'127.0.0.1',port:0})
      const disLocked=deferred(),disUnlock=deferred(),ctl=new AbortController()
      const disOwner=db.write(null,async tx=>{await tx.query('select id from osp_private.estimat_vor_links where id=$1 for update',[bounded.link]);disLocked.resolve();await disUnlock.promise})
      await disLocked.promise
      const remote=fetch('http://127.0.0.1:'+disconnectApp.server.address().port+ackUrl(bounded),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body(bounded)),signal:ctl.signal})
      try{
        await waitUntil(async()=>(await one("select exists(select 1 from pg_stat_activity where pid<>pg_backend_pid() and wait_event_type='Lock' and query ilike '%estimat_link_require%') as waiting")).waiting)
        ctl.abort();await assert.rejects(remote)
        // Закрываем клиентский запрос до отпускания lock; сервер может
        // обнаружить оборванный сокет только при выходе из ожидания SQL.
        await pause(20)
      }finally{ctl.abort();await remote.catch(()=>{});disUnlock.resolve();await disOwner;await disconnectApp.close()}
      assert.deepEqual(await pointers(bounded),pointerBefore);assert.deepEqual(await allBases(bounded),basesBefore)

      // Отсоединённый DB callback продолжает асинхронный кодек. Отказ уже
      // получен, но ни второй content, ни дочерний reader не занимают память.
      const slowApp=Fastify({logger:false})
      installAccess(slowApp,{authenticate:async()=>({user:{id:restricted},who:who(restricted)}),userStatus:{get:async()=>({role:'vors_edit',is_approved:true,is_blocked:false,counterparty_id:null})},openRoutes:[],limiters:{estimatRelease:createRateLimit({max:30,windowMs:60_000})}})
      registerEstimatRelease(slowApp,{estimat:realRuntime,db,isReadOnly:()=>readOnly,now:()=>time,operationMs:300})
      const codecEnter=deferred(),codecExit=deferred(),oldWrite=liveStore.writeContent
      // Возвращение к уже готовой книге идёт через saveProof в prepare.
      await sql("update public.tenders set status='Подготовка ВОР' where id=$1",[f.tender])
      liveStore.writeContent=async(...args)=>{codecEnter.resolve();await codecExit.promise;return oldWrite(...args)}
      const beforeCodec=await pointers(f),beforeCodecBases=await allBases(f)
      const timedForm=slowApp.inject({method:'POST',url:formUrl(f),payload:body(f),headers:{'idempotency-key':id(++serial)}})
      let queuedContent,queuedBook,contentEntered=false,bookEntered=false
      try{
        await Promise.race([codecEnter.promise,timedForm.then(r=>assert.fail('выпуск завершился до кодека: '+r.statusCode))])
        const timed=await timedForm;assert.equal(timed.statusCode,503,timed.body)
        queuedContent=realRuntime.withContent(()=>{contentEntered=true})
        queuedBook=withWorkbookResource(()=>{bookEntered=true})
        await pause(25);assert.equal(contentEntered,false);assert.equal(bookEntered,false)
        codecExit.resolve();await Promise.all([queuedContent,queuedBook]);assert.equal(contentEntered,true);assert.equal(bookEntered,true)
        await realRuntime.release.idle()
        assert.deepEqual(await pointers(f),beforeCodec);assert.deepEqual(await allBases(f),beforeCodecBases)
      }finally{codecExit.resolve();await timedForm.catch(()=>{});await queuedContent?.catch(()=>{});await queuedBook?.catch(()=>{});liveStore.writeContent=oldWrite;await slowApp.close()}

      // Все следующие данные синтетические: одна ВОР и >100 ссылок на
      // разные тендеры, стартовые базисы не приняты после смены токена.
      // Никаких запросов состава для уведомлений.
      time=Date.now()-1000
      const notifyA=id(++serial),notifyB=id(++serial),projectA=id(++serial),projectB=id(++serial),viewerA=id(++serial),viewerB=id(++serial)
      fixture.sql(`insert into public.objects(id,name,address) values(${q(notifyA)},'Лента А','А'),(${q(notifyB)},'Лента Б','Б');
        insert into public.user_roles(user_id,role,full_name,is_approved,is_blocked,object_ids) values
        (${q(viewerA)},'view','Уведомления А',true,false,array[${q(notifyA)}]::uuid[]),
        (${q(viewerB)},'view','Уведомления Б',true,false,array[${q(notifyB)}]::uuid[]);`)
      // Отдельные объекты ленты не смешиваются с прежними тестами выпуска.
      allowed.push(viewerA,viewerB)
      binding(notifyA,projectA);enabled(notifyA,true);binding(notifyB,projectB);enabled(notifyB,true)
      const changed=await newLink({object:notifyA,project:projectA}),other=await newLink({object:notifyB,project:projectB})
      await update(changed,{...changed.data,contentToken:TOKEN('c')},tick());await update(other,{...other.data,contentToken:TOKEN('c')},tick())
      const ids=Array.from({length:101},()=>({t:id(++serial),s:id(++serial),l:id(++serial),b:id(++serial)}))
      await db.write(null,async tx=>{
        await tx.query('create temp table notify_seed(t uuid,s uuid,l uuid,b uuid) on commit drop')
        await tx.query('insert into notify_seed select * from unnest($1::uuid[],$2::uuid[],$3::uuid[],$4::uuid[])',[ids.map(x=>x.t),ids.map(x=>x.s),ids.map(x=>x.l),ids.map(x=>x.b)])
        await tx.query("insert into public.tenders(id,object_id,work_description,status) select t,$1,'Уведомления','Подготовка ВОР' from notify_seed",[notifyA])
        await tx.query("insert into osp_private.tender_vor_slots(id,tender_id,name,created_via,created_by) select s,t,'Слот','tender',$1 from notify_seed",[U.edit])
        await tx.query(`insert into osp_private.estimat_vor_links(id,slot_id,tender_id,object_id,project_id,estimate_id,source_vor_id,source_vor_no,source_name,linked_by,linked_via)
          select l,s,t,$1,$2,$3,$4,1,'Тест',$5,'tender' from notify_seed`,[notifyA,changed.data.projectId,changed.data.estimateId,changed.data.vorId,U.edit])
        await tx.query(`insert into osp_private.estimat_vor_bases(id,link_id,kind,content_token,price_token,hash_schema_version,source_name,source_archived,source_deletion_marked,filters,rows,reviewed_by)
          select n.b,n.l,'start',b.content_token,b.price_token,b.hash_schema_version,b.source_name,b.source_archived,b.source_deletion_marked,b.filters,b.rows,b.reviewed_by
          from notify_seed n join osp_private.estimat_vor_bases b on b.id=$1`,[changed.start])
        await tx.query('update osp_private.estimat_vor_links l set start_basis_id=n.b,ack_basis_id=n.b from notify_seed n where l.id=n.l')
      })
      // Точное свежее окно, включая all-suspended multiplier. Прежние
      // тестовые часы могут быть впереди реального сервера: сбрасываем лишь
      // часы двух синтетических источников в рамках этой проверки.
      time=Date.now();await sql('update osp_private.estimat_live_sources set ok_at=$2,checked_at=$2 where source_vor_id=$1',[changed.data.vorId,new Date(time-1000)])
      await sql('update osp_private.estimat_live_sources set ok_at=$2,checked_at=$2 where source_vor_id=$1',[other.data.vorId,new Date(time-1000)])
      const nBefore=requests.length,page1=await req('GET',notify,undefined,viewerA)
      assert.equal(page1.statusCode,200,page1.body);const p1=page1.json();assert.equal(p1.items.length,100);assert.ok(p1.nextCursor)
      const p2=(await req('GET',notify+'?cursor='+p1.nextCursor,undefined,viewerA)).json()
      const both=[...p1.items,...p2.items],expectedIds=new Set([changed.link,...ids.map(x=>x.l)])
      assert.equal(p2.nextCursor,null);assert.equal(both.length,102);assert.deepEqual(new Set(both.map(x=>x.linkId)),expectedIds)
      assert.ok(both.every(x=>x.objectId===notifyA&&x.contentToken===changed.data.contentToken))
      assert.doesNotMatch(JSON.stringify(both),/priceToken|unitPrice|sourceVorId|release|payload/)
      assert.equal((await req('GET',notify,undefined,none)).statusCode,403)
      assert.equal((await req('GET',notify,undefined,U.contractor)).statusCode,403)
      const bPage=(await req('GET',notify,undefined,viewerB)).json();assert.deepEqual(bPage.items.map(x=>x.linkId),[other.link])
      assert.equal(requests.length,nBefore)
      readOnly=true;assert.equal((await req('GET',notify,undefined,viewerA)).statusCode,503);assert.equal((await req('GET',dl)).statusCode,200);readOnly=false
      await sql('update osp_private.estimat_live_sources set force_full=true where source_vor_id=$1',[changed.data.vorId])
      assert.equal((await req('GET',notify,undefined,viewerA)).json().items.length,0)
      await sql('update osp_private.estimat_live_sources set force_full=false,ok_at=$2,checked_at=$2 where source_vor_id=$1',[changed.data.vorId,new Date(time-180000)])
      assert.equal((await req('GET',notify,undefined,viewerA)).json().items.length,0,'старше 2× интервала')
      await sql("update public.tenders set status='Приостановка тендера' where id=any($1::uuid[])",[[changed.tender,...ids.map(x=>x.t)]])
      assert.equal((await req('GET',notify,undefined,viewerA)).json().items.length,100,'все ссылки приостановлены: 3× интервал')
      await sql("update public.tenders set status='Подготовка ВОР' where id=$1",[changed.tender])
      assert.equal((await req('GET',notify,undefined,viewerA)).json().items.length,0,'одна активная: прежний интервал для всех')
      fixture.sql(read(path.join(ROOT,'migration','rollback',notificationMigration+'_rollback.sql')))
      assert.match(fixture.sql(read(notificationCheck)),/FAIL/)
      assert.equal((await req('GET',notify)).statusCode,503);assert.equal(realRuntime.capability.releaseSchemaReady(),true)
      assert.equal((await req('GET',dl)).statusCode,200)
      fixture.applyFile(ya(notificationMigration));assert.doesNotMatch(fixture.sql(read(notificationCheck)),/FAIL/)
    }finally{readOnly=false;await realRuntime.stop();await app.close()}
  })

})
