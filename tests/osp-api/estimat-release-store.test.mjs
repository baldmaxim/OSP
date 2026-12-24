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
import { createEstimatReleaseStore,createEstimatReleaseStorage,releaseBookOptions,ESTIMAT_BOOK_RELEASE_VERSION } from '../../server/osp-api/src/lib/estimatReleaseStore.js'
import { runCheckChild } from '../../server/osp-api/src/lib/estimatBookCheckRun.js'
import { bookSample,bookRefusal,BOOK_XLSX_TYPE,readBookAnchor } from '../tender/lib/estimat-book-samples.mjs'
import { mutateBook,setCell } from '../tender/lib/estimat-book-synth.mjs'
import { buildEstimatBasis } from '../../server/osp-api/src/shared/estimatLiveDiff.js'
import { createEstimatRuntime } from '../../server/osp-api/src/lib/estimatRuntime.js'
import { ESTIMAT_LIVE_SCOPES, ESTIMAT_SCHEMA_QUERY } from '../../server/osp-api/src/lib/estimatCapability.js'
import { parseInChild } from '../../server/osp-api/src/lib/supplyImport.js'
import { withWorkbookResource } from '../../server/osp-api/src/lib/workbookResource.js'
import { parseVorFileBytes } from '../../server/osp-api/src/shared/vorMaterialsSheet.js'
import * as book from '../../server/osp-api/src/shared/estimatVorBook.js'
import { buildEstimatVorBook } from '../tender/lib/estimat-vor-machine-book.mjs'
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
const O={a:id(1),b:id(2),sample:id(11)},U={admin:id(3),edit:id(4),view:id(5),foreign:id(6),contractor:id(7),blocked:id(8)}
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
const snapshotOf=data=>book.createEstimatReleaseSnapshot(data)
// Синтетическая «книга EstiMat»: только сигнатура zip и метка — оркестрацию испытывает подставная проверка; настоящие образцы и
// настоящий дочерний процесс проверки — в отдельных тестах ниже. Сводка удачной проверки считается по ожиданию якоря.
const SIGNATURE=Buffer.from([0x50,0x4b,3,4])
const syntheticBook=label=>Buffer.concat([SIGNATURE,Buffer.from('синтетическая книга EstiMat: '+label)])
const okSummary=expectation=>{
  const works=expectation.rows.filter(r=>r.kind==='work'&&!r.nameEmpty).length
  const materials=expectation.rows.filter(r=>r.kind==='material'&&!r.nameEmpty).length,named=works+materials
  return {ok:true,code:null,generation:12,revisionMatches:true,orderDiffers:false,empty:named===0,workPositions:works,materialPositions:materials,
    structureRows:named,supplyPositions:materials,invalidBidPositions:false,publicationError:named?null:'empty'}
}
const verdictOf=(expectation,over)=>({...okSummary(expectation),...over})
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
    const snapshot=book.createEstimatReleaseSnapshot(dto),bytes=buildEstimatVorBook(snapshot)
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
  let fixture,db,liveStore,store,time=Date.now(),serial=100,readOnly=false,reads=0,bookReads=0
  let putHook,headHook,afterRead,bookHook,checkHook,delHook,signs=0
  const files=new Map(),contents=new Map(),books=new Map(),calls=[],journal=[],checkLog=[]
  // Срок операции считается по performance.now(): тест сдвигает часы, чтобы «потратить» время без ожидания (skew — только в тестах сроков).
  const realNow=performance.now.bind(performance);let skew=0
  const tick=(ms=1000)=>{time+=ms;return new Date(time)}
  const sql=(query,args=[])=>db.write(null,async tx=>(await tx.query(query,args)).rows)
  const one=async(query,args=[]) => (await sql(query,args))[0]
  const binding=(o,p)=>fixture.asJson(U.admin,`select osp_private.estimat_binding_set(${q(o)},${q(p)},null,null)`)
  const enabled=(o,v)=>fixture.asJson(U.admin,`select osp_private.estimat_binding_live_set(${q(o)},${v})`)
  const storage={
    async put({key,bytes,sha256,signal}) {assert.equal(sha(bytes),sha256);files.set(key,{bytes:Buffer.from(bytes),sha256});await putHook?.(key,signal)},
    async head({key}) {if(headHook)return headHook(key);const f=files.get(key);return {size:f.bytes.length,sha256:f.sha256}},
    async delete({key}) {await delHook?.(key);files.delete(key)},
    async sign({key,fileName,expiresIn}) {signs++;assert.ok(files.has(key));assert.equal(expiresIn,300);assert.match(fileName,/\.xlsx$/);return 'https://test.invalid/signed'},
  }
  // FIFO содержимого — настоящая очередь runtime (в том числе отложенное освобождение до окончания holdUntil); чтение content/книги подставные.
  const base=createEstimatRuntime({config:{}})
  const probe=()=>base.withContent(()=>false,{deadlineMs:40}).catch(()=>true) // true — очередь содержимого занята
  const runtime={
    config:base.config,abortSignal:base.abortSignal,capability:{active:()=>true,bookAvailable:()=>true},withContent:base.withContent,
    async readContent(sourceVorId,opts,consume) {
      assert.equal(opts.etag,null);assert.ok(opts.deadlineMs>0&&opts.deadlineMs<=12000);assert.ok(opts.canStart())
      return base.withContent(async(signal,endDeadline,_check,holdUntil)=>{
        reads++;calls.push(['content',opts.expectedToken])
        const data=structuredClone(contents.get(sourceVorId)),checkedAt=tick()
        if(data.contentToken!==opts.expectedToken)throw Object.assign(new Error('только безопасный код'),{code:'source_changed',contentToken:data.contentToken})
        await afterRead?.(reads,data,checkedAt)
        endDeadline()
        return consume({notModified:false,data,etag:ETAG},{checkedAt,signal,holdUntil})
      },opts)
    },
    async readBook(sourceVorId,opts) {
      assert.equal(await probe(),false,'книга скачивается без FIFO содержимого')
      assert.ok(opts.deadlineMs>0&&opts.deadlineMs<=45_000,'срок скачивания ≤ ESTIMAT_BOOK_TIMEOUT_MS')
      assert.equal(opts.canStart(),true)
      bookReads++;calls.push(['book',opts.expectedToken]);pins.book.push(opts.deadlineMs)
      const data=contents.get(sourceVorId),entry=books.get(sourceVorId)??{},checkedAt=tick()
      await bookHook?.(sourceVorId,opts)
      if(entry.error)throw entry.error
      return {bytes:entry.bytes??syntheticBook(sourceVorId),contentToken:entry.token??data.contentToken,contractSha256:null,checkedAt}
    },
  }
  // Подставная проверка: под FIFO содержимого, с обязательными hold/signal/deadlineAt; итог по умолчанию — «годится».
  const defaultCheck=async(bytes,expectation,opts)=>{
    calls.push(['check',bytes.length]);checkLog.push({bytes,expectation,opts});pins.process.push(opts.deadlineAt-performance.now())
    assert.equal(typeof opts.hold,'function');assert.ok(Number.isFinite(opts.deadlineAt));assert.ok(opts.signal instanceof AbortSignal)
    return okSummary(expectation)
  }
  const pins={book:[],process:[]} // сроки, фактически выданные скачиванию книги (мс) и процессу проверки (мс до deadlineAt)
  const log={info:(fields,text)=>journal.push(['info',fields,text]),warn:(fields,text)=>journal.push(['warn',fields,text])}
  const makeStore=(over={})=>createEstimatReleaseStore({db,liveStore,runtime,storage,checkBook:(...a)=>(checkHook??defaultCheck)(...a),log,
    now:()=>time,isReadOnly:()=>readOnly,intervalSec:60,memoryInfo:()=>({}),sleep:async ms=>{tick(ms)},...over})
  const params=(f,over={})=>({expectedContentToken:f.data.contentToken,idempotencyKey:id(++serial),...over})
  const form=(f,opts=params(f),user=U.edit,s=store)=>s.formRelease(who(user),f.link,opts)
  const ack=(f,expected=f.data.contentToken,user=U.edit)=>store.acknowledge(who(user),f.link,{expectedContentToken:expected})
  const pointers=f=>one(`select l.ack_basis_id as ack,l.last_release_id as release,s.row_version as version
    from osp_private.estimat_vor_links l join osp_private.tender_vor_slots s on s.id=l.slot_id where l.id=$1`,[f.link])
  const allBases=f=>one('select count(*)::int n from osp_private.estimat_vor_bases where link_id=$1',[f.link])
  const releases=f=>sql('select * from osp_private.estimat_vor_releases where link_id=$1 order by seq',[f.link])
  const target=f=>({sourceVorId:f.data.vorId,projectId:f.data.projectId,estimateId:f.data.estimateId})
  const update=async(f,data,checkedAt=tick())=>{contents.set(f.data.vorId,data);await liveStore.saveContent(target(f),data,{etag:ETAG,checkedAt,intervalSec:60});f.data=data}
  // content — готовое тело /content (образец книги EstiMat): связь строится на его ВОР, проекте и смете как есть.
  async function newLink({empty=false,object=O.a,project=P.a,content}={}) {
    const tender=id(++serial),slot=id(++serial),link=id(++serial),start=id(++serial)
    const source=content?content.vorId:id(++serial)
    const data=content?structuredClone(content):{...structuredClone(dto),vorId:source,projectId:project,vorNo:1,contentToken:TOKEN('a'),priceToken:TOKEN('b'),
      name:'Синтетическая ВОР',rows:empty?[]:structuredClone(dto.rows),removed:[]}
    if(content){
      object=O.sample // другие тесты возвращают редактору только O.a: охват на объект образцов выдаём при каждом создании
      fixture.sql(`update public.user_roles set object_ids=(select array(select distinct x from unnest(object_ids||array[${q(O.sample)}]::uuid[]) x)) where user_id=${q(U.edit)}`)
    }
    contents.set(source,data)
    await db.write(null,async tx=>{
      await tx.query("insert into public.tenders(id,object_id,work_description,status) values($1,$2,'Синтетический тендер','Подготовка ВОР')",[tender,object])
      await tx.query("insert into osp_private.tender_vor_slots(id,tender_id,name,created_via,created_by) values($1,$2,'Слот','tender',$3)",[slot,tender,U.edit])
      assert.equal(await liveStore.writeContent(tx,data,{etag:ETAG,checkedAt:tick(),intervalSec:60}),true)
      await tx.query(`insert into osp_private.estimat_vor_links(id,slot_id,tender_id,object_id,project_id,estimate_id,source_vor_id,
        source_vor_no,source_name,linked_by,linked_via) values($1,$2,$3,$4,$5,$6,$7,$9,'История',$8,'tender')`,
      [link,slot,tender,object,data.projectId,data.estimateId,source,U.edit,data.vorNo])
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
    performance.now=()=>realNow()+skew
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
    // Объект образцов книг EstiMat (все образцы — один проект); редактор получает охват и на него.
    const sampleProject=bookSample('regular').content.data.projectId
    fixture.sql(`insert into public.objects(id,name,address) values(${q(O.sample)},'Образцы','А');
      update public.user_roles set object_ids=object_ids||array[${q(O.sample)}]::uuid[] where user_id=${q(U.edit)};`)
    binding(O.sample,sampleProject);enabled(O.sample,true)
  })
  after(async()=>{performance.now=realNow;await base.stop();await db?.close();await fixture?.stop()})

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
  it('первый выпуск: content → book → content с одним токеном, байты EstiMat с точным sha256 и HEAD, ready и ACK одним коммитом; повтор и reuse без книги',async()=>{
    initial=await newLink();firstParams=params(initial)
    const n=reads,nb=bookReads,sent=syntheticBook('первый выпуск');books.set(initial.data.vorId,{bytes:sent})
    calls.length=0;journal.length=0
    first=await form(initial,firstParams)
    assert.deepEqual(calls.map(c=>c[0]),['content','book','check','content'])
    assert.ok(calls.filter(c=>c[0]!=='check').every(c=>c[1]===initial.data.contentToken),'во всех обращениях один expectedToken')
    assert.equal(reads,n+2);assert.equal(bookReads,nb+1)
    assert.equal(first.httpStatus,201);assert.equal(first.body.publicationError,null);assert.equal(first.body.targetVersion,'2')
    assert.equal(first.body.generatorVersion,'estimat-book-1');assert.equal(ESTIMAT_BOOK_RELEASE_VERSION,'estimat-book-1')
    // Проверка получила ожидание якоря из первого /content, а не снимок или машинную книгу.
    assert.equal(checkLog.at(-1).expectation.vorId,initial.data.vorId);assert.equal(checkLog.at(-1).bytes.length,sent.length)
    const [r]=await releases(initial)
    const p=await pointers(initial)
    assert.equal(r.generator_version,'estimat-book-1')
    assert.equal(p.release,r.id);assert.equal(p.ack,r.basis_id);assert.equal(r.status,'ready');assert.equal(r.publication_checked,true)
    // Хранится копия байтов EstiMat: sha256, размер и содержимое равны присланным; метаданные S3 (HEAD) сверены при записи.
    assert.equal(r.file_sha256,sha(sent));assert.equal(r.file_sha256,sha(files.get(r.s3_key).bytes))
    assert.equal(r.file_size,String(sent.length));assert.ok(files.get(r.s3_key).bytes.equals(sent));assert.equal(files.get(r.s3_key).sha256,r.file_sha256)
    assert.equal(r.snapshot_sha256,sha(JSON.stringify(snapshotOf(initial.data))))
    assert.equal((await one('select count(*)::int n from osp_private.estimat_release_orphans where release_id=$1',[r.id])).n,0)
    const meta=await liveStore.readTender(who(U.view),initial.tender)
    const link=meta.slots[0].links[0]
    assert.equal(link.lastReleaseId,r.id);assert.equal(link.acknowledgedByName,'Автор выпуска')
    assert.equal(link.releases[0].publicationChecked,true);assert.equal(link.releases[0].empty,false)
    assert.equal(link.releases[0].createdByName,'Автор выпуска')
    // Журнал службы: успешная проверка с поколением и признаками, без значений ячеек, наименований, ключей и токенов.
    const infos=journal.filter(j=>j[0]==='info')
    assert.equal(infos.length,1);assert.equal(infos[0][1].generation,12);assert.equal(infos[0][1].orderDiffers,false);assert.equal(infos[0][1].revisionMatches,true)
    const logged=JSON.stringify(journal)
    for(const secret of [initial.data.rows[0].description,initial.data.vorId,initial.data.contentToken,initial.data.priceToken,firstParams.idempotencyKey,r.s3_key])
      assert.ok(!logged.includes(secret),'в журнале нет значений ячеек, ключей и токенов: '+secret)
    // Повтор по ключу — готовый ответ без обращений к EstiMat; новый ключ того же токена — готовый выпуск estimat-book-1 без книги и без файла.
    assert.deepEqual(await form(initial,firstParams),first);assert.equal(reads,n+2);assert.equal(bookReads,nb+1)
    const files0=files.size
    const reuse=await form(initial);assert.equal(reuse.httpStatus,200);assert.equal(reuse.body.releaseId,r.id);assert.equal(reads,n+3)
    assert.equal(bookReads,nb+1,'READY-повтор не запрашивает книгу');assert.equal(files.size,files0,'и не пишет новый файл')
    assert.deepEqual(await pointers(initial),p);assert.equal((await releases(initial)).length,1)
    await assert.rejects(form(initial,{...firstParams,batchId:id(++serial)}),{code:'idempotency_conflict'})
    assert.equal((await one('select count(*)::int n from public.s3_documents where owner_id=$1',[initial.tender])).n,0)
    const audit=await one("select old_value,new_value,description,changed_by_name from public.tender_audit_log where tender_id=$1",[initial.tender])
    assert.deepEqual(audit,{old_value:null,new_value:null,description:'Сформирован выпуск живой ВОР EstiMat',changed_by_name:'Автор выпуска'})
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
    checkHook=async(_bytes,expectation)=>verdictOf(expectation,{publicationError:'too_many'})
    let result
    try{result=await form(f)}finally{checkHook=null}
    assert.equal(result.body.publicationError,'too_many');assert.equal(result.body.empty,false)
    const [r]=await releases(f)
    assert.equal(r.publication_checked,true);assert.equal(r.publication_error,'too_many')
    await assert.rejects(sql("update osp_private.estimat_vor_releases set publication_error=null where id=$1",[r.id]),{code:'23514'})
    assert.equal((await store.downloadRelease(who(U.view),r.id)).expires_in,300)
  })
  // Общий разбор отказа: ничего не сохранено (ни PUT, ни базиса, ни указателей), выпуск failed, аренда ключа снята.
  async function refusedRelease(f,opts,check,{s=store}={}) {
    const files0=files.size
    const before=await pointers(f),bases=await allBases(f),count=(await releases(f)).length
    await assert.rejects(form(f,opts,U.edit,s),err=>{check(err);return true})
    assert.equal(files.size,files0,'PUT не выполнялся');assert.deepEqual(await pointers(f),before);assert.deepEqual(await allBases(f),bases)
    const all=await releases(f);assert.equal(all.length,count+1);assert.equal(all.at(-1).status,'failed')
    const lease=await one('select lease_until from osp_private.estimat_release_requests where actor_id=$1 and idempotency_key=$2',[U.edit,opts.idempotencyKey])
    assert.ok(lease.lease_until.getTime()<=time,'аренда ключа снята')
  }
  const checks=()=>calls.filter(c=>c[0]==='check').length
  it('FIFO содержимого занят только на время проверки: книга и PUT/HEAD идут без него, привязка и просмотр связи ждут лишь проверку',async()=>{
    const f=await newLink(),phases=[],inbound=[]
    // «Входящая привязка EstiMat» и «просмотр связи» берут ту же очередь (runtime.withContent, срок 12/15 с включает ожидание).
    const viaFifo=label=>base.withContent(()=>{inbound.push(label)},{deadlineMs:5_000})
    let waiter,entered=false
    bookHook=async()=>{phases.push(['book',await probe()]);await viaFifo('книга')}
    putHook=async()=>{phases.push(['put',await probe()]);await viaFifo('PUT')}
    headHook=async key=>{phases.push(['head',await probe()]);await viaFifo('HEAD');const x=files.get(key);return{size:x.bytes.length,sha256:x.sha256}}
    checkHook=async(_bytes,expectation)=>{
      phases.push(['check',await probe()])
      waiter=viaFifo('проверка').then(()=>{entered=true})
      await pause(60);assert.equal(entered,false,'во время проверки очередь занята: привязка и просмотр связи ждут')
      return okSummary(expectation)
    }
    try{assert.equal((await form(f)).httpStatus,201)}finally{bookHook=putHook=headHook=checkHook=null}
    await waiter
    assert.deepEqual(phases,[['book',false],['check',true],['put',false],['head',false]],'очередь занята [true] только в проверке')
    assert.deepEqual(inbound.sort(),['HEAD','PUT','книга','проверка'].sort())
    assert.equal(await probe(),false)
  })
  it('итоги проверки: 422 с номером строки, book_too_heavy для памяти и срока, 503 для прочих, отмена; выпуск не создан, PUT не было',async()=>{
    const unsupported=(kpRow,reason)=>expectation=>({...verdictOf(expectation,{ok:false,code:'unsupported_content',details:{kpRow,reason}})})
    const failedWith=(kind,kpRow)=>expectation=>verdictOf(expectation,{ok:false,code:'verification_failed',mismatch:kpRow?{kind,kpRow}:{kind},empty:null,publicationError:null})
    const cases=[
      ['«Итого…» в наименовании',unsupported(17,'total_word'),{code:'unsupported_content',status:422,details:{kpRow:17,reason:'total_word'}}],
      ['одни цифры',unsupported(3,'digits_only'),{code:'unsupported_content',status:422,details:{kpRow:3,reason:'digits_only'}}],
      ['слово «наименование»',unsupported(9,'header_word'),{code:'unsupported_content',status:422,details:{kpRow:9,reason:'header_word'}}],
      ['нехватка памяти процесса',failedWith('memory'),{code:'book_too_heavy',status:422}],
      ['срок процесса',failedWith('timeout'),{code:'book_too_heavy',status:422}],
      ['сбой процесса',failedWith('crash'),{code:'verification_failed',status:503}],
      ['процесс без ответа',failedWith('no_answer'),{code:'verification_failed',status:503}],
      ['id ВОР в якоре не совпал',failedWith('vor_id'),{code:'verification_failed',status:503}],
      ['строка якоря не из ожидания',failedWith('unexpected_row',12),{code:'verification_failed',status:503}],
      ['исключение внутри проверки',failedWith('exception'),{code:'verification_failed',status:503}],
      ['отмена вызывающим',()=>({ok:false,code:'aborted'}),{code:'integration_disabled',status:503}],
      ['сводка: «пусто» не сходится с ожиданием',expectation=>verdictOf(expectation,{empty:true,publicationError:'empty'}),{code:'verification_failed',status:503}],
      ['сводка: publicationError вне перечня',expectation=>verdictOf(expectation,{publicationError:'хитрость'}),{code:'verification_failed',status:503}],
      ['сводка: empty не равен publicationError «empty»',expectation=>verdictOf(expectation,{publicationError:'empty'}),{code:'verification_failed',status:503}],
      ['ответ проверки не объект',()=>undefined,{code:'verification_failed',status:503}],
    ]
    for(const [label,verdict,want] of cases) {
      const f=await newLink(),opts=params(f);journal.length=0
      checkHook=async(_bytes,expectation)=>verdict(expectation)
      try {
        await refusedRelease(f,opts,err=>{
          assert.equal(err.code,want.code,label);assert.equal(err.status,want.status,label)
          if(want.details)assert.deepEqual(err.details,want.details,label);else assert.equal(err.details,undefined,label)
        })
      } finally {checkHook=null}
      const logged=JSON.stringify(journal)
      for(const secret of [f.data.rows[0].description,f.data.vorId,f.data.contentToken,opts.idempotencyKey])assert.ok(!logged.includes(secret),label+': в журнале нет '+secret)
      if(want.code==='unsupported_content')assert.deepEqual(journal.map(j=>[j[0],j[1].code,j[1].kpRow,j[1].reason]),[['warn','unsupported_content',want.details.kpRow,want.details.reason]],label)
      if(want.code==='book_too_heavy')assert.equal(journal[0][1].kind,label==='срок процесса'?'timeout':'memory')
    }
    // После постоянного отказа тот же ключ повторяется: после исправления книги выпуск создаётся.
    const f=await newLink(),opts=params(f)
    checkHook=async(_b,expectation)=>verdictOf(expectation,{ok:false,code:'verification_failed',mismatch:{kind:'memory'}})
    await assert.rejects(form(f,opts),{code:'book_too_heavy'});checkHook=null
    assert.equal((await form(f,opts)).httpStatus,201)
  })
  it('ответ EstiMat на книгу: коды отказов ядра, срок повтора 1…120 с, размер, zip и токен; аренда снята, PUT не было',async()=>{
    const fault=(extra,message='закрыто')=>Object.assign(new Error(message),extra)
    const token=TOKEN('d'),c0=checks()
    const cases=[
      ['нет операции в спецификации',{error:fault({code:'book_not_in_api',tenderError:'book_not_in_api'})},{code:'book_not_in_api',status:503}],
      ['EstiMat занят, срок 7 с',{error:fault({tenderError:'estimat_unavailable',retryAfterMs:7000})},{code:'estimat_unavailable',status:503,details:{retryAfter:7}}],
      ['срок округляется вверх: 1,2 с → 2 с',{error:fault({tenderError:'estimat_unavailable',retryAfterMs:1200})},{code:'estimat_unavailable',details:{retryAfter:2}}],
      ['срок меньше секунды → 1 с',{error:fault({tenderError:'estimat_unavailable',retryAfterMs:200})},{code:'estimat_unavailable',details:{retryAfter:1}}],
      ['срок больше предела → 120 с',{error:fault({tenderError:'estimat_unavailable',retryAfterMs:600_000})},{code:'estimat_unavailable',details:{retryAfter:120}}],
      ['срок не назван',{error:fault({tenderError:'estimat_unavailable'})},{code:'estimat_unavailable'}],
      ['сбой сети',{error:fault({code:'network'})},{code:'estimat_unavailable'}],
      ['EstiMat: состав изменился (409)',{error:fault({tenderError:'source_changed',contentToken:token})},{code:'source_changed',status:409,details:{currentContentToken:token}}],
      ['заголовок книги ≠ токену',{token},{code:'source_changed',status:409,details:{currentContentToken:token}}],
      ['нет сохранённого отбора (409)',{error:fault({tenderError:'source_selection_unknown'})},{code:'source_selection_unknown',status:409}],
      ['ВОР не найдена (404)',{error:fault({tenderError:'source_not_found'})},{code:'source_not_found',status:409}],
      ['пустое тело',{bytes:Buffer.alloc(0)},{code:'estimat_unavailable',status:503}],
      ['тело больше ESTIMAT_BOOK_MAX_BYTES',{bytes:Buffer.concat([SIGNATURE,Buffer.alloc(runtime.config.bookMaxBytes-3)])},{code:'source_too_large',status:413}],
      ['тело — не zip',{bytes:Buffer.from('это не книга xlsx')},{code:'estimat_unavailable',status:503}],
    ]
    for(const [label,entry,want] of cases) {
      const f=await newLink(),opts=params(f);books.set(f.data.vorId,entry);journal.length=0
      await refusedRelease(f,opts,err=>{
        assert.equal(err.code,want.code,label);if(want.status)assert.equal(err.status,want.status,label)
        if(want.details)assert.deepEqual(err.details,want.details,label);else assert.equal(err.details,undefined,label)
        assert.equal(err.retryAfter,want.code==='estimat_unavailable'?(want.details?.retryAfter??5):undefined,label+': Retry-After')
        assert.doesNotMatch(String(err.message)+JSON.stringify(err.details??{}),/закрыто/,label+': чужой текст не доходит')
      })
    }
    // Ни один отказ не дошёл до проверки: размер, zip и токен проверяются до дочернего процесса.
    assert.equal(checks(),c0)
    // Ровно ESTIMAT_BOOK_MAX_BYTES предел тела проходит (не source_too_large), но такая книга заведомо тяжёлая — см. тест «тяжёлая книга».
    const g=await newLink();books.set(g.data.vorId,{bytes:Buffer.concat([SIGNATURE,Buffer.alloc(runtime.config.bookMaxBytes-4)])})
    await refusedRelease(g,params(g),err=>assert.equal(err.code,'book_too_heavy'))
  })
  it('нехватка памяти ОСП: до запроса книги и до проверки — release_busy; после HEAD — прежний source_too_large перед вторым /content',async()=>{
    let used=100
    const memoryInfo=()=>({memoryLimit:1024*MiB,rss:100*MiB,aggregateBytes:used*MiB}) // доступно ≈ 896 МиБ − used (резерв 128 МиБ)
    const s=makeStore({memoryInfo})
    const busy=err=>{assert.equal(err.code,'release_busy');assert.equal(err.status,503);assert.equal(err.retryAfter,5);assert.equal(err.details,undefined)}
    // До запроса книги: на /content (6×32 МиБ) памяти хватает, на книгу (2×30 + 6×32 МиБ) — нет; запрос книги не выполнялся.
    let f=await newLink(),opts=params(f),b0=bookReads
    used=690
    await refusedRelease(f,opts,busy,{s});assert.equal(bookReads,b0,'книга не запрашивалась')
    used=100;assert.equal((await form(f,opts,U.edit,s)).httpStatus,201,'после освобождения памяти тот же ключ повторяется')
    // До проверки: книга 11 МиБ скачана (на книгу 252 МиБ хватает), на процесс проверки (480 + 22 МиБ) места нет — процесс не запускался, PUT не было.
    f=await newLink();opts=params(f);b0=bookReads;const c0=checks();books.set(f.data.vorId,{bytes:Buffer.concat([SIGNATURE,Buffer.alloc(11*MiB-4)])})
    used=600
    await refusedRelease(f,opts,busy,{s});assert.equal(bookReads,b0+1,'книга скачана');assert.equal(checks(),c0,'проверка не запускалась')
    used=100
    // Резерв проверки — min(480, 250 + 32 × МиБ) МиБ процесса + 2 × размер книги. При used=420 доступно ≈ 476 МиБ: книга 6 МиБ
    // (442 + 12 = 454 МиБ, меньше прежних 480+) и малая проходят, книга 11 МиБ (480 + 22 = 502 МиБ) — release_busy до запуска процесса.
    used=420
    f=await newLink();assert.equal((await form(f,params(f),U.edit,s)).httpStatus,201,'малая книга: резерв ≈ 250 МиБ помещается')
    f=await newLink();books.set(f.data.vorId,{bytes:Buffer.concat([SIGNATURE,Buffer.alloc(6*MiB-4)])});const c1=checks()
    assert.equal((await form(f,params(f),U.edit,s)).httpStatus,201,'книга 6 МиБ: резерв по размеру меньше потолка 480 МиБ');assert.equal(checks(),c1+1)
    f=await newLink();opts=params(f);books.set(f.data.vorId,{bytes:Buffer.concat([SIGNATURE,Buffer.alloc(11*MiB-4)])})
    await refusedRelease(f,opts,busy,{s});assert.equal(checks(),c1+1,'проверка книги 11 МиБ не запускалась')
    used=100
    // После HEAD перед вторым /content действует прежний резерв: source_too_large, второго обращения нет.
    f=await newLink();opts=params(f);const n=reads,before=await pointers(f)
    headHook=key=>{used=800;const x=files.get(key);return{size:x.bytes.length,sha256:x.sha256}}
    try{await assert.rejects(form(f,opts,U.edit,s),{code:'source_too_large',status:413})}finally{headHook=null;used=100}
    assert.equal(reads,n+1,'второго обращения к /content нет');assert.deepEqual(await pointers(f),before);assert.equal((await releases(f))[0].status,'failed')
  })
  it('реальный runtime rate=1: добровольное ожидание вне FIFO, content → book → content с паузой темпа перед книгой и перед вторым чтением',async()=>{
    const f=await newLink(),requests=[],kinds=[],limiterWaits=[],pacing=[]
    let discovery=true,budgetProbe=false,lowBudget=false
    const specSha='a'.repeat(64),response=(data,headers={})=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json',...headers}})
    const actual=createEstimatRuntime({
      db:{read:async(_who,fn)=>fn({query:async(query)=>{assert.equal(query,ESTIMAT_SCHEMA_QUERY);return{rows:[{ready:true,liveReady:true}]}}})},
      config:{live:true,liveRatePerMinute:1,baseUrl:'https://estimat.example.invalid',token:'estm_example.synthetic-release-key',timeoutMs:10_000},
      deps:{now:()=>time,estimatClient:{
        sleep:async ms=>{if(budgetProbe)lowBudget=true;else if(!discovery){limiterWaits.push(ms);assert.ok(ms<=12_000,'ожидание ограничителя не растёт до минуты')};tick(ms)},
        fetch:async(url,opts)=>{
          const u=new URL(url)
          if(u.pathname.endsWith('/capabilities'))return response({data:{role:'engineer',scopes:ESTIMAT_LIVE_SCOPES,projectId:null,expiresAt:null,apiVersion:'1.38.0',contractSha256:specSha}})
          if(u.pathname.endsWith('/openapi.json'))return response({info:{version:'1.38.0'},paths:{'/vors/{vorId}/content':{get:{}},'/vors/{vorId}/book':{get:{}}}},{'x-contract-sha256':specSha,etag:'"spec"'})
          const kind=u.pathname.split('/').at(-1)
          assert.ok(kind==='content'||kind==='book')
          assert.equal(u.searchParams.get('expectedToken'),f.data.contentToken)
          assert.ok(!opts.headers['if-none-match'])
          requests.push(time);kinds.push(kind)
          if(kind==='book')return new Response(syntheticBook('темп'),{headers:{'content-type':BOOK_XLSX_TYPE,'x-vor-content-token':f.data.contentToken}})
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
      assert.deepEqual(kinds,['content','book','content']);assert.ok(requests[1]-requests[0]>=60_000);assert.ok(requests[2]-requests[1]>=60_000)
      // Пауза темпа — добровольная, вне FIFO: перед книгой и перед вторым чтением; сам ограничитель корзины ждать не заставляли.
      assert.equal(pacing.length,2);assert.ok(pacing.every(ms=>ms>0&&ms<=60_000))
      assert.deepEqual(limiterWaits,[])
      // Следующий GET успевает в виртуальные часы лимитера, но между
      // постановкой в очередь и onRequest заканчивается память. Транспорт
      // не должен маскировать именно собственный отказ и выполнять fetch.
      budgetProbe=true
      const before=await pointers(f)
      const limited=makeStore({runtime:actual,memoryInfo:()=>({memoryLimit:1024*MiB,rss:100*MiB,aggregateBytes:(lowBudget?900:100)*MiB})})
      await assert.rejects(form(f,params(f),U.edit,limited),{code:'source_too_large',status:413})
      assert.equal(lowBudget,true);assert.equal(requests.length,3)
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
  it('срок: нет времени — release_deadline до запроса книги, до запуска проверки и до PUT/HEAD; срок PUT/HEAD ограничен остатком',async()=>{
    const deadline=ms=>performance.now()+ms
    const noTime=err=>{
      assert.equal(err.code,'release_deadline');assert.equal(err.status,503);assert.equal(err.retryAfter,5);assert.equal(err.details,undefined)
      assert.equal(err.message,'Не хватило времени сформировать выпуск — повторите позже')
    }
    // 1) Порог до запроса книги — RESERVE_AFTER_BOOK + MIN_BOOK_MS = 75 с: при 60 с книга не запрашивается, ничего не сохранено.
    let f=await newLink(),b0=bookReads,c0=checks()
    await refusedRelease(f,params(f,{deadlineAt:deadline(60_000)}),noTime)
    assert.equal(bookReads,b0,'книга не запрашивалась');assert.equal(checks(),c0)
    // 2) Книга 10 МиБ: ожидаемое время проверки 5 с/МиБ = 50 с. При остатке 90 с на проверку остаётся 40 с — процесс не запускается.
    f=await newLink();books.set(f.data.vorId,{bytes:Buffer.concat([SIGNATURE,Buffer.alloc(10*MiB-4)])});b0=bookReads
    await refusedRelease(f,params(f,{deadlineAt:deadline(90_000)}),noTime)
    assert.equal(bookReads,b0+1,'книга скачана');assert.equal(checks(),c0,'проверка не запускалась')
    //    Контроль: при остатке 110 с (на проверку 60 ≥ 50) та же книга проверяется.
    f=await newLink();books.set(f.data.vorId,{bytes:Buffer.concat([SIGNATURE,Buffer.alloc(10*MiB-4)])})
    assert.equal((await form(f,params(f,{deadlineAt:deadline(110_000)}))).httpStatus,201);assert.equal(checks(),c0+1)
    // 3) Проверка заняла почти всё: остаток < RESERVE_AFTER_PUT (20 с) — отказ до PUT.
    f=await newLink()
    checkHook=async(_b,expectation)=>{skew+=85_000;return okSummary(expectation)}
    try{await refusedRelease(f,params(f,{deadlineAt:deadline(100_000)}),noTime)}finally{checkHook=null;skew=0}
    // 4) PUT занял время: HEAD уже нельзя уложить в резерв — отказ до HEAD; файл остаётся следом уборки.
    f=await newLink();const o0=(await one('select count(*)::int n from osp_private.estimat_release_orphans')).n
    putHook=()=>{skew+=85_000}
    try {
      await assert.rejects(form(f,params(f,{deadlineAt:deadline(100_000)})),err=>{noTime(err);return true})
    } finally {putHook=null;skew=0}
    assert.equal((await releases(f))[0].status,'failed');assert.equal((await one('select count(*)::int n from osp_private.estimat_release_orphans')).n,o0+1)
    // 5) Срок PUT — min(PUT_MS, остаток − RESERVE_AFTER_PUT): при остатке ≈ 21 с вызов обрывается примерно через секунду, а не через 90 с.
    f=await newLink()
    checkHook=async(_b,expectation)=>{skew+=79_000;return okSummary(expectation)}
    putHook=(_key,signal)=>new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    const began=realNow()
    try {
      await assert.rejects(form(f,params(f,{deadlineAt:deadline(100_000)})),{code:'storage_unavailable'})
    } finally {checkHook=null;putHook=null;skew=0}
    const took=realNow()-began
    assert.ok(took>=400&&took<5_000,'PUT оборван по остатку, а не по PUT_MS: '+Math.round(took)+' мс')
    assert.equal((await releases(f))[0].status,'failed')
    // 6) Сроки закреплены числами: скачивание — min(ESTIMAT_BOOK_TIMEOUT_MS, остаток − 70 с); процесс — min(120 с, остаток − 50 с).
    const pin=async ms=>{
      const g=await newLink();pins.book.length=pins.process.length=0
      assert.equal((await form(g,params(g,ms===null?{}:{deadlineAt:deadline(ms)}))).httpStatus,201)
      return {book:pins.book.at(-1),process:pins.process.at(-1)}
    }
    let got=await pin(100_000)
    assert.ok(got.book<=30_000&&got.book>25_000,'остаток 100 с: книге ≤ 30 с (100 − 70), получила '+got.book)
    assert.ok(got.process<=50_000&&got.process>45_000,'остаток 100 с: процессу ≤ 50 с (100 − 50), получил '+Math.round(got.process))
    got=await pin(200_000)
    assert.equal(got.book,45_000,'остаток 200 с: книге ESTIMAT_BOOK_TIMEOUT_MS')
    assert.ok(got.process<=120_000&&got.process>115_000,'остаток 200 с: процессу ESTIMAT_BOOK_CHECK_TIMEOUT_MS, получил '+Math.round(got.process))
    got=await pin(null)
    assert.equal(got.book,45_000);assert.ok(got.process<=120_000&&got.process>115_000,'без срока операции — пределы настроек')
  })
  it('timeout проверки: book_too_heavy только при щедром сроке процесса (≥ 60 с и ≥ 2 × ожидаемого по размеру), memory — всегда',async()=>{
    const timeoutVerdict=kind=>(_b,expectation)=>verdictOf(expectation,{ok:false,code:'verification_failed',mismatch:{kind},empty:null,publicationError:null})
    const heavy=err=>{assert.equal(err.code,'book_too_heavy');assert.equal(err.status,422);assert.equal(err.details,undefined);assert.equal(err.retryAfter,undefined)}
    const transient=err=>{assert.equal(err.code,'verification_failed');assert.equal(err.status,503);assert.equal(err.details,undefined)}
    const big=n=>Buffer.concat([SIGNATURE,Buffer.alloc(n*MiB-4)])
    const run=async(label,kind,{ms,megabytes},check)=>{
      const f=await newLink();if(megabytes)books.set(f.data.vorId,{bytes:big(megabytes)});journal.length=0
      checkHook=timeoutVerdict(kind)
      try{await refusedRelease(f,params(f,ms===undefined?{}:{deadlineAt:performance.now()+ms}),check)}finally{checkHook=null}
      const warn=journal.find(j=>j[0]==='warn')
      assert.equal(warn[1].kind,kind,label);assert.ok(Number.isFinite(warn[1].processMs),label+': в журнале срок процесса')
      return warn[1].processMs
    }
    // Малая книга: порог — max(60 с, 2 × 20 с) = 60 с. Остаток 200 с даёт процессу 120 с — «тяжёлая»; остаток 100 с — 50 с — временный отказ.
    assert.ok(await run('щедрый срок','timeout',{ms:200_000},heavy)>=110_000)
    assert.ok(await run('срок урезан остатком','timeout',{ms:100_000},transient)<=50_000)
    assert.ok(await run('без срока операции','timeout',{},heavy)===120_000)
    // Книга 11 МиБ: ожидаемое 55 с, порог 110 с. Остаток 150 с → процессу 100 с (временный отказ), 175 с → 120 с («тяжёлая»).
    assert.ok(await run('11 МиБ, процессу 100 с','timeout',{ms:150_000,megabytes:11},transient)<110_000)
    assert.ok(await run('11 МиБ, процессу 120 с','timeout',{ms:175_000,megabytes:11},heavy)>=110_000)
    // memory доказывает тяжесть при любом сроке процесса.
    assert.ok(await run('memory на коротком сроке','memory',{ms:100_000},heavy)<=50_000)
    assert.ok(await run('memory без срока','memory',{},heavy)===120_000)
  })
  it('тяжёлая книга: больше 12 МиБ — book_too_heavy сразу, без очереди, процесса и PUT; до 12 МиБ проверка идёт, при нехватке остатка — release_deadline без очереди',async()=>{
    const big=n=>Buffer.concat([SIGNATURE,Buffer.alloc(n*MiB-4)])
    let waits=0
    const spied=makeStore({runtime:{...runtime,withContent:(...a)=>{waits++;return base.withContent(...a)}}})
    // 13 МиБ: даже при огромном остатке — постоянный отказ, очередь содержимого не занималась, проверка не запускалась.
    for(const [label,deadlineAt] of [['без срока операции',undefined],['остаток 200 с',performance.now()+200_000]]) {
      const f=await newLink(),c0=checks(),b0=bookReads;books.set(f.data.vorId,{bytes:big(13)});journal.length=0;waits=0
      await refusedRelease(f,params(f,deadlineAt===undefined?{}:{deadlineAt}),err=>{
        assert.equal(err.code,'book_too_heavy',label);assert.equal(err.status,422);assert.equal(err.details,undefined);assert.equal(err.retryAfter,undefined)
      },{s:spied})
      assert.equal(waits,0,label+': очередь содержимого не занималась');assert.equal(checks(),c0,label+': checkBook не вызывался');assert.equal(bookReads,b0+1)
      assert.deepEqual(journal.map(j=>[j[0],j[1].code,j[1].kind,j[1].sizeMiB]),[['warn','book_too_heavy','heavy_by_size',13]],label)
    }
    // Порог — строго больше 12 МиБ: книги 11 и 12 МиБ проверяются, очередь занимается на проверку.
    for(const megabytes of [11,12]) {
      const f=await newLink(),c0=checks();books.set(f.data.vorId,{bytes:big(megabytes)})
      waits=0
      assert.equal((await form(f,params(f),U.edit,spied)).httpStatus,201,megabytes+' МиБ проходит')
      assert.equal(checks(),c0+1,megabytes+' МиБ: проверка запущена');assert.ok(waits>=1)
    }
    // 11 МиБ при малом остатке: ожидаемая проверка 55 с, после резерва 50 с её не уложить — release_deadline ДО очереди (без ожидания в ней).
    const f=await newLink(),c0=checks();books.set(f.data.vorId,{bytes:big(11)});waits=0
    await refusedRelease(f,params(f,{deadlineAt:performance.now()+100_000}),err=>{
      assert.equal(err.code,'release_deadline');assert.equal(err.status,503);assert.equal(err.retryAfter,5)
    },{s:spied})
    assert.equal(checks(),c0);assert.equal(waits,0,'в очередь не вставали: остаток − резерв ≤ ожидаемого времени проверки')
    // Контроль: остатка с запасом (200 с) хватает — та же книга проверяется.
    const g=await newLink();books.set(g.data.vorId,{bytes:big(11)})
    assert.equal((await form(g,params(g,{deadlineAt:performance.now()+200_000}),U.edit,spied)).httpStatus,201)
  })
  it('очередь содержимого занята дольше ожидания перед проверкой — release_busy, а не «EstiMat недоступен»; проверка не запускалась',async()=>{
    const f=await newLink(),gate=deferred(),inside=deferred(),c0=checks()
    let holder
    // После скачивания книги очередь занимает чужая работа (привязка EstiMat или просмотр связи); остатка хватает лишь на ≈ 2 с ожидания.
    bookHook=async()=>{
      holder=base.withContent(async()=>{inside.resolve();await gate.promise})
      await inside.promise;skew+=28_000
    }
    const began=realNow()
    try {
      await refusedRelease(f,params(f,{deadlineAt:performance.now()+100_000}),err=>{
        assert.equal(err.code,'release_busy');assert.equal(err.status,503);assert.equal(err.retryAfter,5);assert.equal(err.details,undefined)
      })
    } finally {bookHook=null;skew=0;gate.resolve();await holder}
    const took=realNow()-began
    assert.ok(took>=1_000&&took<8_000,'ждали очередь в пределах остатка, а не CHECK_QUEUE_MS (15 с): '+Math.round(took)+' мс')
    assert.equal(checks(),c0,'проверка не запускалась');assert.equal(await probe(),false)
  })
  it('отмена клиента во время проверки: процесс снимается, очередь содержимого и ресурс книг свободны только после close',async()=>{
    const f=await newLink(),opts=params(f),ac=new AbortController(),closed=deferred(),inCheck=deferred()
    const puts=files.size
    checkHook=async(_bytes,_expectation,o)=>{
      o.hold(closed.promise) // как runCheckChild: освобождение — по событию close процесса
      inCheck.resolve()
      await new Promise(resolve=>o.signal.addEventListener('abort',resolve,{once:true}))
      return {ok:false,code:'aborted'}
    }
    const running=form(f,{...opts,signal:ac.signal})
    let refused;running.catch(e=>{refused=e})
    try {
      await inCheck.promise;ac.abort()
      await assert.rejects(running,{code:'integration_disabled'})
      // Итог уже возвращён, но процесс ещё не закрыт: очередь содержимого и ресурс книг заняты.
      assert.equal(await probe(),true,'очередь содержимого занята до close')
      await assert.rejects(withWorkbookResource(()=>assert.fail('ресурс отдан до close'),{waitMs:40}),{code:'busy'})
      closed.resolve()
      await waitUntil(async()=>!await probe())
      assert.equal(await withWorkbookResource(()=>42,{waitMs:2000}),42)
    } finally {checkHook=null;closed.resolve();ac.abort()}
    assert.equal(refused.code,'integration_disabled');assert.equal(files.size,puts,'PUT не было')
    assert.equal((await releases(f))[0].status,'failed')
    assert.equal((await form(f,opts)).httpStatus,201,'тот же ключ после отмены повторяется')
  })
  it('образец «no-materials»: настоящая проверка — «Итого…» в наименовании работы даёт 422 с номером строки «КП», без значений в журнале',async()=>{
    const sample=bookSample('no-materials'),work=readBookAnchor(sample.bytes).rows.filter(x=>x.kind==='work')[1]
    const bytes=mutateBook(sample.bytes,wb=>setCell(wb.Sheets['КП'],'D'+work.row,'Итого работ'))
    const f=await newLink({content:sample.content.data});books.set(f.data.vorId,{bytes:Buffer.from(bytes)});journal.length=0
    await refusedRelease(f,params(f),err=>{
      assert.equal(err.code,'unsupported_content');assert.equal(err.status,422);assert.deepEqual(err.details,{kpRow:work.row,reason:'total_word'})
    },{s:makeStore({checkBook:runCheckChild})})
    assert.deepEqual(journal.map(j=>[j[0],j[1].code,j[1].kpRow,j[1].reason]),[['warn','unsupported_content',work.row,'total_word']])
    const logged=JSON.stringify(journal)
    for(const secret of ['Итого работ',...f.data.rows.map(r=>r.description),f.data.vorId,f.data.contentToken])assert.ok(!logged.includes(secret),'в журнале нет '+secret)
  })
  it('отмена клиента при настоящем дочернем процессе проверки: итог — отключено, очередь и ресурс освобождаются после close, PUT не было',async()=>{
    const sample=bookSample('small-1'),f=await newLink({content:sample.content.data}),ac=new AbortController()
    books.set(f.data.vorId,{bytes:sample.bytes})
    const n=files.size
    // Настоящий runCheckChild: процесс запущен, отмена приходит сразу после запуска — итог «отменено», процесс снимается SIGKILL.
    checkHook=(bytes,expectation,o)=>{queueMicrotask(()=>ac.abort());return runCheckChild(bytes,expectation,o)}
    try{await assert.rejects(form(f,{...params(f),signal:ac.signal}),{code:'integration_disabled'})}finally{checkHook=null}
    await waitUntil(async()=>!await probe(),10_000)
    assert.equal(await withWorkbookResource(()=>42,{waitMs:10_000}),42)
    assert.equal(files.size,n);assert.equal((await releases(f))[0].status,'failed')
  })
  // ── Настоящий транспорт EstiMat (runtime + подставной fetch): образцы книг и отказы /book ──
  const SPEC_SHA='c'.repeat(64)
  async function liveRuntime({book=true,bookMaxBytes,onBook}={}) {
    const seen=[]
    const json=(data,headers={})=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json',...headers}})
    const actual=createEstimatRuntime({
      db:{read:async(_who,fn)=>fn({query:async query=>{assert.equal(query,ESTIMAT_SCHEMA_QUERY);return{rows:[{ready:true,liveReady:true}]}}})},
      config:{live:true,liveRatePerMinute:60,baseUrl:'https://estimat.example.invalid',token:'estm_example.synthetic-release-key',timeoutMs:10_000,
        ...(bookMaxBytes?{bookMaxBytes}:{})},
      deps:{now:()=>time,estimatClient:{sleep:async ms=>{tick(ms)},fetch:async url=>{
        const u=new URL(url)
        if(u.pathname.endsWith('/capabilities'))return json({data:{role:'engineer',scopes:ESTIMAT_LIVE_SCOPES,projectId:null,expiresAt:null,apiVersion:'1.38.0',contractSha256:SPEC_SHA}})
        if(u.pathname.endsWith('/openapi.json'))return json({info:{version:'1.38.0'},paths:{'/vors/{vorId}/content':{get:{}},...(book?{'/vors/{vorId}/book':{get:{}}}:{})}},
          {'x-contract-sha256':SPEC_SHA,etag:'"spec"'})
        const parts=u.pathname.split('/'),kind=parts.at(-1),vorId=parts.at(-2)
        seen.push([kind,u.searchParams.get('expectedToken')])
        if(kind==='content')return json({data:contents.get(vorId)},{etag:ETAG,'x-contract-sha256':SPEC_SHA})
        assert.equal(kind,'book');return onBook(vorId,u)
      }}},
    })
    await actual.capability.refresh();assert.equal(actual.capability.active(),true)
    tick(60_000)
    return {runtime:actual,seen}
  }
  const bookReply=(bytes,token)=>new Response(bytes,{headers:{'content-type':BOOK_XLSX_TYPE,'x-vor-content-token':token,'cache-control':'no-store'}})
  const refusalReply=name=>{
    const r=bookRefusal(name)
    return new Response(JSON.stringify(r.body),{status:r.status,headers:{'content-type':r.headers['content-type'],...(r.headers['retry-after']?{'retry-after':r.headers['retry-after']}:{})}})
  }
  it('образец «regular»: настоящий транспорт и настоящая проверка — хранятся байты EstiMat без изменений, sha256 и HEAD сходятся, три обращения с одним токеном',async()=>{
    const sample=bookSample('regular'),f=await newLink({content:sample.content.data}),token=sample.headers['x-vor-content-token']
    assert.equal(token,f.data.contentToken)
    const live=await liveRuntime({onBook:()=>bookReply(sample.bytes,token)})
    try {
      journal.length=0
      const result=await form(f,params(f),U.edit,makeStore({runtime:live.runtime,checkBook:runCheckChild}))
      assert.equal(result.httpStatus,201);assert.equal(result.body.generatorVersion,'estimat-book-1')
      assert.equal(result.body.publicationError,null);assert.equal(result.body.empty,false);assert.equal(result.body.fileSize,sample.bytes.length)
      assert.deepEqual(live.seen,[['content',token],['book',token],['content',token]])
      const [r]=await releases(f)
      assert.equal(r.status,'ready');assert.equal(r.generator_version,'estimat-book-1')
      assert.equal(r.file_sha256,sha(sample.bytes));assert.equal(r.file_size,String(sample.bytes.length))
      assert.ok(files.get(r.s3_key).bytes.equals(sample.bytes),'в хранилище — байты EstiMat без изменений');assert.equal(files.get(r.s3_key).sha256,sha(sample.bytes))
      assert.equal(r.snapshot_sha256,sha(JSON.stringify(snapshotOf(f.data))))
      // Журнал: поколение генератора из якоря и признаки; regular — книга с перестановкой строк (порядок не совпал, B2 совпал).
      const infos=journal.filter(j=>j[0]==='info')
      assert.equal(infos.length,1);assert.equal(infos[0][1].generation,12);assert.equal(infos[0][1].orderDiffers,true);assert.equal(infos[0][1].revisionMatches,true)
      assert.equal(infos[0][1].publicationError,null)
      const logged=JSON.stringify(journal)
      for(const secret of [...f.data.rows.map(x=>x.description),f.data.vorId,token,f.data.currentRevision.id])assert.ok(!logged.includes(secret),'в журнале нет '+secret)
    } finally {await live.runtime.stop()}
  })
  it('отказы /book настоящего транспорта: токен заголовка, 409, 404, 429, 503, 400, размер, не-zip и нет операции — коды ядра, срок повтора и снятая аренда',async()=>{
    let reply
    const live=await liveRuntime({bookMaxBytes:MiB,onBook:(vorId,u)=>reply(vorId,u)})
    const s=makeStore({runtime:live.runtime})
    try {
      const sample409=bookRefusal('refusal-409-content_changed').body.details.contentToken
      const cases=[
        ['заголовок книги ≠ токену',f=>bookReply(syntheticBook('иной'),TOKEN('f')),{code:'source_changed',details:{currentContentToken:TOKEN('f')}}],
        ['409 content_changed',()=>refusalReply('refusal-409-content_changed'),{code:'source_changed',details:{currentContentToken:sample409}}],
        ['409 vor_selection_unknown',()=>refusalReply('refusal-409-vor_selection_unknown'),{code:'source_selection_unknown'}],
        ['404',()=>refusalReply('refusal-404-not_found'),{code:'source_not_found'}],
        ['503 database_busy, Retry-After 5',()=>refusalReply('refusal-503-database_busy'),{code:'estimat_unavailable',details:{retryAfter:5},retryAfter:5}],
        ['429 rate_limited, Retry-After 1',()=>refusalReply('refusal-429-rate_limited'),{code:'estimat_unavailable',details:{retryAfter:1},retryAfter:1}],
        ['400 validation_failed',()=>refusalReply('refusal-400-validation_failed'),{code:'estimat_unavailable',retryAfter:5}],
        ['тело больше ESTIMAT_BOOK_MAX_BYTES',f=>bookReply(Buffer.concat([SIGNATURE,Buffer.alloc(MiB)]),f.data.contentToken),{code:'source_too_large'}],
        ['тело — не zip',f=>bookReply(Buffer.from('это не книга xlsx'),f.data.contentToken),{code:'estimat_unavailable',retryAfter:5}],
      ]
      for(const [label,make,want] of cases) {
        const f=await newLink(),opts=params(f),c0=checks()
        reply=()=>make(f)
        await refusedRelease(f,opts,err=>{
          assert.equal(err.code,want.code,label)
          if(want.details)assert.deepEqual(err.details,want.details,label);else assert.equal(err.details,undefined,label)
          if(want.code==='estimat_unavailable')assert.equal(err.retryAfter,want.retryAfter,label+': Retry-After')
        },{s})
        assert.equal(checks(),c0,label+': до проверки не дошло')
        tick(60_000) // 429 откладывает следующий запрос корзины
      }
    } finally {await live.runtime.stop()}
    // Нет операции в спецификации: книга не запрашивается; готовый ответ по ключу воспроизводится и без неё.
    const noBook=await liveRuntime({book:false,onBook:()=>assert.fail('книга не запрашивается')})
    try {
      const ready=await newLink(),readyOpts=params(ready)
      assert.equal((await form(ready,readyOpts)).httpStatus,201)
      const sNoBook=makeStore({runtime:noBook.runtime}),fresh=await newLink()
      await refusedRelease(fresh,params(fresh),err=>{assert.equal(err.code,'book_not_in_api');assert.equal(err.status,503);assert.equal(err.retryAfter,undefined);assert.equal(err.details,undefined)},{s:sNoBook})
      assert.deepEqual(noBook.seen.map(x=>x[0]),['content'],'второе обращение — отказ до запроса книги')
      assert.equal((await form(ready,readyOpts,U.edit,sNoBook)).httpStatus,201,'повтор по ключу — сохранённый ответ')
    } finally {await noBook.runtime.stop()}
  })
  it('маршрут с настоящим ядром: нет операции — book_not_in_api (повтор по ключу работает), 422 с kpRow/reason, 503 с Retry-After, нехватка памяти — release_busy',async()=>{
    let bookReady=true
    const capability={active:()=>true,releaseSchemaReady:()=>true,bookAvailable:()=>bookReady,refresh:async()=>{},releaseSchemaFailed(){},notificationsSchemaFailed(){}}
    const app=Fastify({logger:false}),busyMemory=()=>({memoryLimit:1024*MiB,rss:100*MiB,aggregateBytes:690*MiB})
    let release=makeStore()
    installAccess(app,{authenticate:async()=>({user:{id:U.edit},who:who(U.edit)}),
      userStatus:{get:async()=>({role:'edit',is_approved:true,is_blocked:false,counterparty_id:null})},openRoutes:[],
      limiters:{estimatRelease:createRateLimit({max:99,windowMs:60_000})}})
    registerEstimatRelease(app,{estimat:{capability,release:{formRelease:(...a)=>release.formRelease(...a)},abortSignal:base.abortSignal,config:{liveIntervalSec:60},releaseStorageReady:()=>true},
      db,isReadOnly:()=>readOnly,now:()=>time})
    await app.ready()
    const post=(f,key=id(++serial))=>app.inject({method:'POST',url:'/api/estimat/links/'+f.link+'/releases',headers:{authorization:'Bearer x','idempotency-key':key},
      payload:{expectedContentToken:f.data.contentToken}})
    try {
      // book_not_in_api: новая работа отклонена до обращений к EstiMat; повтор готового ответа по тому же ключу работает.
      const f1=await newLink(),key=id(++serial),done=await post(f1,key)
      assert.equal(done.statusCode,201,done.body)
      bookReady=false
      const r0=reads,b0=bookReads,f2=await newLink(),refused=await post(f2)
      assert.equal(refused.statusCode,503);assert.deepEqual(refused.json(),{code:'book_not_in_api',error:'EstiMat пока не отдаёт книгу ВОР — выпуск недоступен'})
      assert.equal(refused.headers['retry-after'],undefined);assert.equal(reads,r0);assert.equal(bookReads,b0)
      const replay=await post(f1,key);assert.equal(replay.statusCode,201);assert.deepEqual(replay.json(),done.json())
      bookReady=true
      // 422 с номером строки и причиной.
      checkHook=async(_b,e)=>verdictOf(e,{ok:false,code:'unsupported_content',details:{kpRow:21,reason:'digits_only'}})
      const f3=await newLink(),bad=await post(f3)
      checkHook=null
      assert.equal(bad.statusCode,422,bad.body);assert.deepEqual(bad.json().details,{kpRow:21,reason:'digits_only'});assert.equal(bad.json().code,'unsupported_content')
      assert.doesNotMatch(bad.body,new RegExp(f3.data.rows[0].description))
      // 503 EstiMat с названным сроком и без него: заголовок Retry-After и details.retryAfter.
      const f4=await newLink();books.set(f4.data.vorId,{error:Object.assign(new Error('x'),{tenderError:'estimat_unavailable',retryAfterMs:7000})})
      const busy=await post(f4);assert.equal(busy.statusCode,503);assert.equal(busy.headers['retry-after'],'7');assert.deepEqual(busy.json().details,{retryAfter:7})
      books.set(f4.data.vorId,{error:Object.assign(new Error('x'),{tenderError:'estimat_unavailable'})})
      const plain=await post(f4);assert.equal(plain.headers['retry-after'],'5');assert.equal(plain.json().details,undefined)
      // Нехватка памяти ОСП до запроса книги — release_busy с Retry-After.
      release=makeStore({memoryInfo:busyMemory})
      const f5=await newLink(),b1=bookReads,low=await post(f5)
      release=makeStore()
      assert.equal(low.statusCode,503);assert.equal(low.json().code,'release_busy');assert.equal(low.headers['retry-after'],'5');assert.equal(bookReads,b1)
      // Тяжёлая книга: постоянный 422 без повтора.
      checkHook=async(_b,e)=>verdictOf(e,{ok:false,code:'verification_failed',mismatch:{kind:'timeout'}})
      const f6=await newLink(),heavy=await post(f6)
      checkHook=null
      assert.equal(heavy.statusCode,422);assert.equal(heavy.json().code,'book_too_heavy');assert.equal(heavy.headers['retry-after'],undefined)
    } finally {checkHook=null;await app.close()}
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
    // Прочие провалившиеся выпуски этого файла тоже оставили следы уборки: за такт — не больше 20, поэтому берём несколько тактов.
    const sweep=async()=>{for(let i=0;i<30&&files.has(orphan.s3_key);i++)await store.cleanupReleaseObjects()}
    const done=await store.cleanupReleaseObjects()
    assert.ok(done.deleted>0)
    await sweep()
    assert.equal(files.has(orphan.s3_key),false);assert.ok(files.has(ready.s3_key))
    files.set(orphan.s3_key,archived) // поздний PUT после неоднозначного результата
    tick(DAY+1000)
    await sweep()
    assert.equal(files.has(orphan.s3_key),false);assert.ok(files.has(ready.s3_key))
    // Сбой удаления сохраняет запись. После семи суток успех завершает её.
    files.set(orphan.s3_key,archived);tick(7*DAY);delHook=()=>{throw Error('синтетический отказ удаления')}
    try{await store.cleanupReleaseObjects()}finally{delHook=null}
    assert.ok(files.has(orphan.s3_key));tick(6*60_000)
    await sweep()
    assert.equal(files.has(orphan.s3_key),false)
    assert.equal((await one('select count(*)::int n from osp_private.estimat_release_orphans where release_id=$1',[orphan.release_id])).n,0)
    assert.ok(files.has(ready.s3_key))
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
      if(u.pathname.endsWith('/capabilities'))return reply({data:{role:'engineer',scopes:ESTIMAT_LIVE_SCOPES,projectId:null,expiresAt:null,apiVersion:'1.38.0',contractSha256:hash}})
      if(u.pathname.endsWith('/openapi.json'))return reply({info:{version:'1.38.0'},paths:{'/vors/{id}/content':{get:{}},'/vors/{id}/book':{get:{}}}},{'x-contract-sha256':hash})
      const data=contents.get(u.pathname.split('/').at(-2));assert.ok(data);assert.equal(u.searchParams.get('expectedToken'),data.contentToken)
      if(u.pathname.endsWith('/book'))return new Response(syntheticBook(data.vorId),{headers:{'content-type':BOOK_XLSX_TYPE,'x-vor-content-token':data.contentToken}})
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
