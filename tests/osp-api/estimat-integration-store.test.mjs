// Э6а: настоящая временная PostgreSQL, права одной несуперпользовательской учётки,
// реальные миграции живых ВОР и функции версий файлов; EstiMat не вызываем, DTO синтетический.
import { describe,it,before,after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { ROOT,OWNER,signalDbSkip,startSignalDb,uuid } from './lib/signal-db.mjs'
import { createEstimatLiveStore } from '../../server/osp-api/src/lib/estimatLiveStore.js'
import { createEstimatIntegrationStore,fingerprintEstimatRequest,ESTIMAT_LINK_ROUTE } from '../../server/osp-api/src/lib/estimatIntegrationStore.js'
import { buildEstimatBasis } from '../../server/osp-api/src/shared/estimatLiveDiff.js'
import { createServer } from 'node:http'
import Fastify from '../../server/osp-api/node_modules/fastify/fastify.js'
import { installAccess } from '../../server/osp-api/src/lib/access.js'
import { createRateLimit } from '../../server/osp-api/src/lib/limits.js'
import { createIdentity } from '../../server/osp-api/src/lib/auth/identity.js'
import { createApiKeyStore, hashKey } from '../../server/osp-api/src/lib/apiKeys.js'
import { createEstimatRuntime } from '../../server/osp-api/src/lib/estimatRuntime.js'
import { ESTIMAT_LIVE_SCOPES } from '../../server/osp-api/src/lib/estimatCapability.js'
import { registerEstimatIntegration, ESTIMAT_LIST_URL } from '../../server/osp-api/src/routes/estimatIntegration.js'
import { OPEN_ROUTES } from '../../server/osp-api/src/open-routes.js'
import { captureTenderSample } from './lib/estimat-tender-samples.mjs'
import { VOR_DIVISIONS } from '../../src/utils/vorDivisions.js'

const E6='20270323_estimat_inbound_links',DIV='20270417_estimat_inbound_division'
const ya=n=>path.join(ROOT,'migration','yandex',n+'.sql')
const read=n=>fs.readFileSync(n,'utf8')
const check=ya(E6+'.check'),backup=path.join(ROOT,'migration','backup','checks',E6+'.sql')
const rollback=path.join(ROOT,'migration','rollback',E6+'_rollback.sql')
const divCheck=ya(DIV+'.check'),divRollback=path.join(ROOT,'migration','rollback',DIV+'_rollback.sql')
const DIVISIONS=VOR_DIVISIONS.map(d=>({code:d.value,label:d.label}))
const dto=JSON.parse(read(path.join(ROOT,'integration','osp-tender','samples','content-200-regular.json'))).response.body.data
const id=n=>uuid('e6',n)
const q=v=>v==null?'null':"'"+String(v).replaceAll("'","''")+"'"
const who=userId=>({userId,email:''})
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return{promise,resolve}}
const TOKEN=c=>'sha256:'+c.repeat(64)
const P={a:dto.projectId,b:id(1),new:id(2)}
const O={a:id(3),b:id(4)}
const T={main:id(10),manual:id(11),paused:id(12),procedure:id(13),closed:id(14),deleted:id(15),materials:id(16),b:id(17),fail:id(18)}
const D={single:id(20),g1:id(21),g2:id(22),group:id(23),prior:id(24),current:id(25),rd:id(26),race:id(27),raceGroup:id(28),fail:id(29)}
const U={admin:id(30),a:id(31),view:id(32),b:id(33),contractor:id(34),blocked:id(35),unknown:id(36),none:id(37)}
const K={a:id(40),revocable:id(41),rates:id(42),expired:id(43),revoked:id(44),origin:id(45),rotate:id(46),expiring:id(47)}
const SUB=id(50),COR=id(51),CP=id(52)
const ORIGIN='https://tender.example.invalid'
const ETAG='W/"fixture"'
const source=(n,{projectId=P.a,estimateId=dto.estimateId,archived=false}={})=>({...structuredClone(dto),vorId:id(100+n),
  projectId,estimateId,vorNo:n+1,name:'Синтетическая ВОР '+n,contentToken:TOKEN((n%15+1).toString(16)),priceToken:TOKEN('f'),archived})
const bodyFor=(data,targetVorId=null,expectedTargetVersion=null,replaceConfirmed=false)=>({
  estimatProjectId:data.projectId,estimateId:data.estimateId,sourceVorId:data.vorId,sourceContentToken:data.contentToken,
  targetVorId,expectedTargetVersion,replaceConfirmed,name:targetVorId===null?'Новый слот':null,actorName:'Чужое имя из тела',
})
const fingerprint=(body,tenderId=T.main,actorSub=SUB)=>fingerprintEstimatRequest({body,actorSub,tenderId})
function fnText(file,name) {
  const text=read(file),start=text.indexOf('CREATE OR REPLACE FUNCTION '+name+'('),end=text.indexOf('\n$$;',start)
  assert.ok(start>=0&&end>start)
  return text.slice(start,end+4)
}
const skip=process.env.ESTIMAT_INBOUND_STATIC_ONLY==='1'?'только быстрые проверки':signalDbSkip

describe('Э6а: канонический отпечаток и закрытость SQL',()=>{
  it('отпечаток не зависит от порядка ключей и регистра UUID, включает sub/тендер/actorName, не принимает лишние данные',()=>{
    const b=bodyFor(source(1))
    const reversed=Object.fromEntries(Object.entries(b).reverse())
    assert.equal(fingerprint(b),fingerprint(reversed))
    assert.equal(fingerprint(b),fingerprint({...b,sourceVorId:b.sourceVorId.toUpperCase()}))
    assert.notEqual(fingerprint(b),fingerprint({...b,actorName:'Другое имя'}))
    assert.notEqual(fingerprint(b),fingerprint(b,T.manual))
    assert.notEqual(fingerprint(b),fingerprint(b,T.main,id(777)))
    assert.throws(()=>fingerprint({...b,unitPrice:1}),{code:'invalid_request'})
    assert.throws(()=>fingerprint({...b,sourceContentToken:'кривой'}),{code:'invalid_request'})
    assert.throws(()=>fingerprint({...b,targetVorId:D.single,expectedTargetVersion:null}),{code:'invalid_request'})
  })
  it('миграция/проверка/откат только Яндекс, шлюз не расширен и не удаляются данные',()=>{
    const sql=read(ya(E6))
    assert.doesNotMatch(sql,/^--\s*osp:allow/m)
    assert.doesNotMatch(sql,/CREATE (TABLE|VIEW|FUNCTION public\.)/i)
    assert.equal(read(check),read(backup))
    assert.doesNotMatch(read(rollback).replace(/--.*$/gm,''),/DROP TABLE|DELETE FROM|CASCADE|TRUNCATE/i)
    for (const name of ['allow.json','db-sections.json','allow-contractor.json','allow-self-contractor.json']) {
      assert.doesNotMatch(read(path.join(ROOT,'server','osp-api','src','data',name)),/estimat_inbound_/)
    }
  })
  it('20270417: копия проверки, откат — дословно прежнее тело функции, миграция меняет только её',()=>{
    const fn='osp_private.estimat_inbound_list',sql=read(ya(DIV))
    assert.equal(read(divCheck),read(path.join(ROOT,'migration','backup','checks',DIV+'.sql')))
    assert.equal(fnText(divRollback,fn),fnText(ya(E6),fn))
    for(const text of [sql,read(divRollback)]){
      assert.equal(text.match(/CREATE OR REPLACE FUNCTION/g).length,1)
      assert.doesNotMatch(text.replace(/--.*$/gm,''),/DROP |ALTER |GRANT |REVOKE |DELETE FROM|INSERT |UPDATE /i)
    }
    // Кроме подразделения тело прежнее: охват, статусы, порядок и курсор не тронуты.
    const plain=fnText(ya(DIV),fn).replaceAll("'hasDivision',true,",'').replace("    'division',t.vor_division,\n",'').replace(',t.vor_division\n','\n')
    assert.equal(plain,fnText(ya(E6),fn))
  })
})

describe('Э6а: реальные SQL и транзакции', {skip,timeout:900000},()=>{
  let fixture,db,liveStore,store,time=Date.now(),readOnly=false
  let serial=800
  let initial,manual,latest
  const tick=(ms=1000)=>{time+=ms;return new Date(time)}
  const internal=(sql,values=[])=>db.write(null,async tx=>(await tx.query(sql,values)).rows)
  const select=(sql,values=[])=>db.read(null,async tx=>(await tx.query(sql,values)).rows)
  const one=async(sql,values=[]) => (await select(sql,values))[0]
  const counts=()=>one(`select (select count(*)::int from osp_private.tender_vor_slots) as slots,
    (select count(*)::int from osp_private.estimat_vor_links) as links,(select count(*)::int from osp_private.estimat_live_sources) as sources,
    (select count(*)::int from osp_private.estimat_vor_bases) as bases,(select count(*)::int from public.tender_audit_log) as audit`)
  const binding=(o,p)=>fixture.asJson(U.admin,`select osp_private.estimat_binding_set(${q(o)},${q(p)},null,null)`)
  const enabled=(o,v)=>fixture.asJson(U.admin,`select osp_private.estimat_binding_live_set(${q(o)},${v})`)
  const list=(project=P.a,user=U.a,query={})=>store.listTenders(who(user),{estimatProjectId:project,...query})
  const tender=async(t,project=P.a,user=U.a)=>(await list(project,user)).items.find(x=>x.tenderId===t)
  const status=(t,s)=>internal('update public.tenders set status=$2 where id=$1',[t,s])
  const claim=(dataBody,t=T.main,key=K.a,idem=id(++serial),sub=SUB)=>store.claimRequest({
    apiKeyId:key,idempotencyKey:idem,requestSha256:fingerprint(dataBody,t,sub),route:ESTIMAT_LINK_ROUTE,correlationId:COR,
  })
  const attach=(t,b,data,c,{user=U.a,actorSub=SUB,key=c.apiKeyId,checkedAt=tick()}={})=>
    store.attachLink(who(user),t,b,{data,etag:ETAG,checkedAt,apiKeyId:key,claim:c,correlationId:COR,actorSub})
  const execute=async(t,b,data,opts={})=>{
    const c=await claim(b,t,opts.key??K.a,opts.idem??id(++serial))
    assert.equal(c.kind,'claimed')
    try {return await attach(t,b,data,c,opts)} catch(err) {await store.releaseClaim(c);throw err}
  }
  const reject=(p,code)=>assert.rejects(p,{code})
  const pollTarget=d=>({sourceVorId:d.vorId,projectId:d.projectId,estimateId:d.estimateId,etag:ETAG,hasPayload:true,intervalMultiplier:1})
  const pollSave=(data,checkedAt=tick())=>liveStore.saveContent(pollTarget(data),data,{checkedAt,etag:ETAG,intervalSec:60})

  before(async()=>{
    fixture=await startSignalDb({migrate:false})
    fixture.sql(`create table public.tenders(id uuid primary key,object_id uuid references public.objects(id) on delete set null,
      work_description text not null,status text not null,tender_type text not null default 'main',deleted_at timestamptz,
      department text not null default 'construction',public_tender_number integer,created_at timestamptz default now(),
      vor_division text check(vor_division is null or vor_division in (${VOR_DIVISIONS.map(d=>q(d.value)).join(',')})));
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
    // Настоящие функции версий и отметок снабжения. Путь bid_access подрядчика в этой
    // заготовке не реализуется (actor подрядчика не доходит до списка, это отдельно проверяется).
    fixture.sql(fnText(path.join(ROOT,'supabase','migrations','20261010_r2ab_employee_only.sql'),'public.osp_is_employee'))
    fixture.sql("create function public.bid_access(uuid) returns text language sql stable as $$ select null::text $$")
    fixture.sql(fnText(ya('20270307_s3_document_versions'),'public.bid_vor_superseded'))
    fixture.sql(fnText(ya('20270307_s3_document_versions'),'public.s3_documents_version_guard')+
      `\ncreate trigger s3_documents_version_guard before insert or update of version_group_id,owner_type,owner_id,doc_category
      on public.s3_documents for each row when (new.version_group_id is not null) execute function public.s3_documents_version_guard();`)
    assert.match(fixture.sql(read(check)),/^FAIL/m)
    assert.match(fixture.sqlError(read(ya(E6))).message,/требует каркаса/)
    assert.match(fixture.sql(read(divCheck)),/^FAIL/m)
    assert.match(fixture.sqlError(read(ya(DIV))).message,/требует 20270323/)
    fixture.applyFile(ya('20261111_api_keys'));fixture.applyFile(ya('20270319_estimat_live_vor'))
    fixture.applyFile(ya('20270320_estimat_api_key_scope'));fixture.applyFile(ya('20270321_estimat_live_read'))
    fixture.applyFile(ya(E6));fixture.applyFile(ya(E6))
    assert.doesNotMatch(fixture.sql(read(check)),/FAIL/)
    db=await fixture.serverDb({max:6})
    liveStore=createEstimatLiveStore({db,now:()=>time,isReadOnly:()=>readOnly})
    store=createEstimatIntegrationStore({db,liveStore,now:()=>time,publicOrigin:ORIGIN,isReadOnly:()=>readOnly,intervalSec:60})
    fixture.sql(`insert into public.objects(id,name,address) values(${q(O.a)},'Объект А','А'),(${q(O.b)},'Объект Б','Б');
      insert into public.roles(key,label,object_scoped) values('admin','Администратор',false),('edit','Правка',true),('view','Просмотр',true),
        ('none','Без прав',false),('contractor','Подрядчик',false);
      insert into public.role_permissions(role,section,can_view,can_edit) values
        ('edit','tenders',true,true),('view','vors',true,false),('contractor','tenders',true,true);
      insert into public.counterparties(id,name) values(${q(CP)},'ООО Тест');
      insert into public.user_roles(user_id,role,full_name,is_approved,is_blocked,counterparty_id,object_ids) values
        (${q(U.admin)},'admin','Администратор',true,false,null,'{}'),(${q(U.a)},'edit','Сотрудник А',true,false,null,array[${q(O.a)}]::uuid[]),
        (${q(U.view)},'view','Просмотр А',true,false,null,array[${q(O.a)}]::uuid[]),(${q(U.b)},'edit','Сотрудник Б',true,false,null,array[${q(O.b)}]::uuid[]),
        (${q(U.contractor)},'contractor','Подрядчик',true,false,${q(CP)},'{}'),(${q(U.blocked)},'admin','Заблокирован',false,true,null,'{}'),
        (${q(U.none)},'none','Без прав',true,false,null,'{}');
      insert into public.tenders(id,object_id,work_description,status,public_tender_number,tender_type,deleted_at) values
        (${q(T.main)},${q(O.a)},'Тендер основной','Заявка на тендер',118,'main',null),
        (${q(T.manual)},${q(O.a)},'Ручные ВОР','Подготовка ВОР',119,'main',null),
        (${q(T.paused)},${q(O.a)},'Пауза','Приостановка тендера',120,'main',null),
        (${q(T.procedure)},${q(O.a)},'Процедура','Идет тендерная процедура',121,'main',null),
        (${q(T.closed)},${q(O.a)},'Закрытый','Завершен',122,'main',null),
        (${q(T.deleted)},${q(O.a)},'Удалённый','Подготовка ВОР',123,'main',now()),
        (${q(T.materials)},${q(O.a)},'Материалы','Подготовка ВОР',124,'materials',null),
        (${q(T.b)},${q(O.b)},'Чужой','Подготовка ВОР',125,'main',null),
        (${q(T.fail)},${q(O.a)},'Для отката','Подготовка ВОР',126,'main',null);
      insert into public.s3_documents(id,owner_type,owner_id,s3_key,file_name,doc_category,version_group_id,created_at) values
        (${q(D.single)},'tender',${q(T.manual)},'single','Одиночная.xlsx','vor_statement',null,'2026-10-01'),
        (${q(D.g1)},'tender',${q(T.manual)},'g1','Старая.xlsx','vor',${q(D.group)},'2026-10-01'),
        (${q(D.g2)},'tender',${q(T.manual)},'g2','Последняя.xlsx','vor',${q(D.group)},'2026-10-02'),
        (${q(D.prior)},'tender',${q(T.manual)},'prior','Снабжение старая.xlsx','vor_statement',null,'2026-10-01'),
        (${q(D.current)},'tender',${q(T.manual)},'current','Снабжение новая.xlsx','vor_statement',null,'2026-10-02'),
        (${q(D.rd)},'tender',${q(T.manual)},'rd','РД.xlsx','rd',null,'2026-10-02'),
        (${q(D.race)},'tender',${q(T.manual)},'race','Гонка.xlsx','vor_statement',null,'2026-10-01'),
        (${q(D.fail)},'tender',${q(T.fail)},'fail','Откат.xlsx','vor_statement',null,'2026-10-01');
      insert into public.tender_supply_sources(tender_id,s3_document_id,prior_document_ids) values
        (${q(T.manual)},${q(D.current)},array[${q(D.prior)}]::uuid[]);
      insert into public.tender_counterparty_proposals(tender_id,counterparty_id,price) values(${q(T.main)},${q(CP)},54321);
      insert into osp_private.api_keys(id,name,key_prefix,key_hash,scopes,expires_on,revoked_at) values
        (${q(K.a)},'Тест','a',${q('1'.repeat(64))},array['estimat'],null,null),
        (${q(K.revocable)},'Отзываемый','b',${q('2'.repeat(64))},array['estimat'],null,null),
        (${q(K.rates)},'Расценки','c',${q('3'.repeat(64))},array['kp'],null,null),
        (${q(K.expired)},'Просроченный','d',${q('4'.repeat(64))},array['estimat'],'2000-01-01',null),
        (${q(K.revoked)},'Отозванный','e',${q('5'.repeat(64))},array['estimat'],null,now()),
        (${q(K.origin)},'Первый ключ','f',${q('6'.repeat(64))},array['estimat'],null,null),
        (${q(K.rotate)},'Новый ключ','g',${q('7'.repeat(64))},array['estimat'],null,null),
        (${q(K.expiring)},'Срок ключа','h',${q('8'.repeat(64))},array['estimat'],null,null);`)
    binding(O.a,P.a);enabled(O.a,true);binding(O.b,P.b)
  })
  after(async()=>{await fixture?.stop()})

  it('GET границы привязки, прав, статусов, точная форма и ручные линии',async()=>{
    assert.equal((await one('select not rolsuper and not rolbypassrls as safe from pg_roles where rolname=current_user')).safe,true)
    assert.deepEqual(await list(P.new),{binding:{state:'not_bound',objectId:null,objectName:null},items:[],nextCursor:null})
    assert.deepEqual(await list(P.a,U.b),{binding:{state:'not_bound',objectId:null,objectName:null},items:[],nextCursor:null})
    const disabled=await list(P.b,U.b)
    assert.deepEqual(disabled,{binding:{state:'disabled',objectId:O.b,objectName:'Объект Б'},items:[],nextCursor:null})
    const r=await list()
    assert.deepEqual(r.binding,{state:'bound',objectId:O.a,objectName:'Объект А'})
    assert.ok(r.items.every(t=>!['Завершен','Перезапуск'].includes(t.status.label)&&t.type==='main'))
    for(const excluded of [T.closed,T.deleted,T.materials,T.b]) assert.ok(!r.items.some(t=>t.tenderId===excluded))
    const main=r.items.find(t=>t.tenderId===T.main)
    assert.deepEqual(main.status,{code:'request',label:'Подготовка ВОР'})
    assert.equal(main.number,'118');assert.equal(main.url,ORIGIN+'/tenders/'+T.main)
    assert.equal(main.canAttach,true);assert.equal(main.canCreateVor,true)
    assert.deepEqual(r.items.find(t=>t.tenderId===T.procedure).status,{code:'procedure',label:'Идёт тендерная процедура'})
    assert.equal(r.items.find(t=>t.tenderId===T.paused).canAttach,false)
    const manualList=r.items.find(t=>t.tenderId===T.manual).vors
    assert.deepEqual(manualList.map(s=>s.targetVorId).sort(),[D.single,D.group,D.current,D.race].sort())
    assert.equal(manualList.find(s=>s.targetVorId===D.group).name,'Последняя')
    assert.ok(manualList.every(v=>v.kind==='manual'&&v.targetVersion==='0'&&v.link===null&&v.actuality===null))
    assert.doesNotMatch(JSON.stringify(r),/priceToken|unitPrice|payload|counterparty|54321|createdAt|department/)
    assert.ok((await list(P.a,U.view)).items.every(t=>!t.canAttach&&!t.canCreateVor&&t.vors.every(v=>!v.canAttach)))
    assert.deepEqual((await list(P.a,U.a,{q:'118'})).items.map(t=>t.tenderId),[T.main])
    assert.deepEqual((await list(P.a,U.a,{q:'ручные'})).items.map(t=>t.tenderId),[T.manual])
    for(const u of [U.contractor,U.none]) await reject(list(P.a,u),'actor_forbidden')
    for(const u of [U.unknown,U.blocked]) await reject(list(P.a,u),'actor_unknown')
    await reject(list(P.a,U.a,{cursor:'invalid'}),'invalid_request')
  })

  it('keyset 50 строк: точные created_at/id даже одинаковое время, строгий контекст курсора',async()=>{
    const rows=Array.from({length:55},(_,i)=>`(${q(id(300+i))},${q(O.a)},'Пагинация','Подготовка ВОР',${500+i},'2026-12-01 12:00:00.123456+00')`)
    await internal('insert into public.tenders(id,object_id,work_description,status,public_tender_number,created_at) values '+rows.join(','))
    const first=await list(P.a,U.a,{q:'Пагинация'})
    assert.equal(first.items.length,50);assert.ok(first.nextCursor)
    const second=await list(P.a,U.a,{q:'Пагинация',cursor:first.nextCursor})
    assert.equal(second.items.length,5);assert.equal(second.nextCursor,null)
    assert.equal(new Set([...first.items,...second.items].map(x=>x.tenderId)).size,55)
    await reject(list(P.a,U.a,{q:'Другое',cursor:first.nextCursor}),'invalid_request')
    await reject(list(P.b,U.a,{q:'Пагинация',cursor:first.nextCursor}),'invalid_request')
    const c=JSON.parse(Buffer.from(first.nextCursor,'base64url').toString())
    assert.ok(c.at.includes('.123456'))
    const bad=Buffer.from(JSON.stringify({...c,at:'2026-02-31T12:00:00+00:00'})).toString('base64url')
    await reject(list(P.a,U.a,{q:'Пагинация',cursor:bad}),'invalid_request')
    await internal("delete from public.tenders where work_description='Пагинация'")
  })

  it('F6: q из 300 кириллических знаков — курсор v:2 ≤ 296 знаков, вторая страница; чужой q — отказ; v:1 отклоняется',async()=>{
    const Q=Array.from({length:300},(_,i)=>'абвгдежзийклмнопрстуфхцчшщъыьэюя'[i%32]).join('')
    const rows=Array.from({length:55},(_,i)=>`(${q(id(400+i))},${q(O.a)},${q(Q)},'Подготовка ВОР',${600+i},'2026-12-02 12:00:00.654321+00')`)
    await internal('insert into public.tenders(id,object_id,work_description,status,public_tender_number,created_at) values '+rows.join(','))
    const first=await list(P.a,U.a,{q:Q})
    assert.equal(first.items.length,50);assert.ok(first.nextCursor.length<=296,'длина курсора '+first.nextCursor.length)
    const c=JSON.parse(Buffer.from(first.nextCursor,'base64url').toString())
    assert.equal(c.v,2);assert.equal(c.q,undefined);assert.ok(c.at.includes('.654321'))
    const second=await list(P.a,U.a,{q:Q,cursor:first.nextCursor})
    assert.equal(second.items.length,5);assert.equal(second.nextCursor,null)
    assert.equal(new Set([...first.items,...second.items].map(x=>x.tenderId)).size,55)
    await reject(list(P.a,U.a,{q:Q.slice(0,299),cursor:first.nextCursor}),'invalid_request')
    await reject(list(P.b,U.a,{q:Q,cursor:first.nextCursor}),'invalid_request')
    const v1=Buffer.from(JSON.stringify({v:1,projectId:c.projectId,q:Q,objectId:c.objectId,at:c.at,id:c.id})).toString('base64url')
    await reject(list(P.a,U.a,{q:Q,cursor:v1}),'invalid_request')
    await internal('delete from public.tenders where work_description='+q(Q))
  })

  it('подразделение: до миграции 20270417 полей нет, после — справочник и код, остальное прежнее; откат возвращает прежний ответ',async()=>{
    const people=[[P.a,U.a],[P.a,U.admin],[P.a,U.view],[P.a,U.b],[P.b,U.b],[P.new,U.a]]
    const all=()=>Promise.all(people.map(([p,u])=>list(p,u)))
    const plain=r=>{const {divisions:_,...rest}=r;return{...rest,items:rest.items.map(({division:_d,...t})=>t)}}
    const codes=r=>Object.fromEntries(r.items.map(t=>[t.tenderId,t.division]))
    await internal("update public.tenders set vor_division=case id when $1::uuid then 'monolith' when $2::uuid then 'finishing' end where id in ($1,$2)",[T.main,T.procedure])
    await internal(`insert into public.tenders(id,object_id,work_description,status,public_tender_number,vor_division,created_at) values ${
      Array.from({length:55},(_,i)=>`(${q(id(500+i))},${q(O.a)},'Страницы','Подготовка ВОР',${700+i},'electrical','2026-12-03 12:00:00.5+00')`).join(',')}`)
    const before=await all(),page=await list(P.a,U.a,{q:'Страницы'}),empty=await list(P.a,U.a,{q:'нет такого'})
    for(const r of [...before,page,empty]){
      assert.equal('divisions' in r,false);assert.ok(r.items.every(t=>!('division' in t)))
    }
    assert.match(fixture.sql(read(divCheck)),/^FAIL/m)

    fixture.applyFile(ya(DIV));fixture.applyFile(ya(DIV))
    assert.doesNotMatch(fixture.sql(read(divCheck)),/^FAIL/m);assert.doesNotMatch(fixture.sql(read(check)),/^FAIL/m)
    const after=await all()
    assert.deepEqual(after.map(plain),before,'те же тендеры, права, порядок и привязка у каждого пользователя')
    for(const r of after)assert.deepEqual(r.divisions,DIVISIONS,'справочник в порядке показа — и у not_bound/disabled')
    const own=codes(after[0])
    assert.equal(own[T.main],'monolith');assert.equal(own[T.procedure],'finishing');assert.equal(own[T.manual],null)
    assert.deepEqual(await list(P.a,U.a,{q:'нет такого'}),{...empty,divisions:DIVISIONS},'пустой поиск не прячет фильтр')
    // Курсор, выданный до миграции, годится после неё.
    const second=await list(P.a,U.a,{q:'Страницы',cursor:page.nextCursor})
    assert.equal(second.items.length,5);assert.deepEqual(second.divisions,DIVISIONS)
    assert.ok(second.items.every(t=>t.division==='electrical'))
    assert.equal((await list(P.a,U.a,{q:'Страницы'})).nextCursor,page.nextCursor)
    for(const u of [U.contractor,U.none]) await reject(list(P.a,u),'actor_forbidden')

    fixture.sql(read(divRollback))
    assert.match(fixture.sql(read(divCheck)),/^FAIL/m);assert.doesNotMatch(fixture.sql(read(check)),/^FAIL/m)
    assert.deepEqual(await all(),before)
    await internal("delete from public.tenders where work_description='Страницы'")
  })

  it('preflight без мутаций: actor/edit/охват/closed/suspended/project/live/version',async()=>{
    const data=source(1),b=bodyFor(data),before=await counts()
    assert.equal((await store.preflightAttach(who(U.a),T.main,b)).targetVorId,null)
    await reject(store.preflightAttach(who(U.view),T.main,b),'actor_forbidden')
    await reject(store.preflightAttach(who(U.unknown),T.main,b),'actor_unknown')
    await reject(store.preflightAttach(who(U.b),T.main,b),'tender_not_found')
    for(const t of [T.closed,T.deleted,T.paused]) await reject(store.preflightAttach(who(U.a),t,b),'tender_not_active')
    await reject(store.preflightAttach(who(U.a),T.materials,b),'tender_not_found')
    await reject(store.preflightAttach(who(U.a),T.main,bodyFor(source(2,{projectId:P.b}))), 'project_mismatch')
    await reject(store.preflightAttach(who(U.b),T.b,bodyFor(source(2,{projectId:P.b}))), 'object_not_enabled')
    const m=await store.preflightAttach(who(U.a),T.manual,bodyFor(data,D.single,'0'))
    assert.equal(m.manualFileId,D.single);assert.equal(m.manualGroupId,null)
    await assert.rejects(store.preflightAttach(who(U.a),T.manual,bodyFor(data,D.single,'1')),
      e=>e.code==='target_version_conflict'&&e.details.currentTargetVersion==='0')
    assert.deepEqual(await counts(),before)
  })

  it('claim: persisted scope/срок/отзыв, конфликт отпечатка, конкурентная аренда и stale takeover',async()=>{
    const b=bodyFor(source(1))
    for(const key of [K.rates,K.expired,K.revoked,id(999)]) await reject(claim(b,T.main,key),'api_key_invalid')
    const idem=id(++serial),hash=fingerprint(b)
    const results=await Promise.allSettled([claim(b,T.main,K.a,idem),claim(b,T.main,K.a,idem)])
    const first=results.find(x=>x.status==='fulfilled').value
    assert.equal(first.kind,'claimed')
    assert.equal(results.find(x=>x.status==='rejected').reason.code,'idempotency_in_progress')
    assert.equal(results.find(x=>x.status==='rejected').reason.retryAfter,5)
    await reject(store.claimRequest({apiKeyId:K.a,idempotencyKey:idem,requestSha256:'0'.repeat(64),route:ESTIMAT_LINK_ROUTE,correlationId:COR}),'idempotency_conflict')
    tick(61000)
    const next=await claim(b,T.main,K.a,idem)
    assert.notEqual(next.lease,first.lease);assert.equal(next.requestSha256,hash)
    assert.equal(await store.releaseClaim(first),false)
    const n=await counts()
    await reject(attach(T.main,b,source(1),first),'idempotency_in_progress')
    assert.deepEqual(await counts(),n)
    assert.equal(await store.releaseClaim(next),true)
    assert.equal(await store.releaseClaim(next),false)
  })

  it('создание 201 + exact idempotency replay и повторная авторизация только просмотра',async()=>{
    const data=source(1),b=bodyFor(data),idem=id(++serial)
    initial=await execute(T.main,b,data,{idem})
    assert.equal(initial.httpStatus,201)
    assert.equal(initial.body.actuality,'not_released');assert.equal(initial.body.replaced,null)
    assert.equal(initial.body.targetVersion,'2')
    assert.equal(initial.body.url,ORIGIN+'/tenders/'+T.main+'?tab=package#vor-'+initial.body.targetVorId)
    const l=await one('select * from osp_private.estimat_vor_links where id=$1',[initial.body.linkId])
    assert.equal(l.linked_by,U.a);assert.equal(l.linked_by_name,'Сотрудник А');assert.equal(l.linked_via,'estimat')
    assert.equal(l.api_key_id,K.a);assert.equal(l.correlation_id,COR)
    assert.equal(l.start_basis_id,l.ack_basis_id);assert.equal(l.last_release_id,null)
    const basis=await one('select * from osp_private.estimat_vor_bases where id=$1',[l.start_basis_id])
    assert.deepEqual(basis.rows,buildEstimatBasis(data).rows)
    assert.doesNotMatch(JSON.stringify(basis.rows),/unitPrice|"total"|priceToken/)
    const saved=await one('select status,http_status,response,expires_at from osp_private.integration_requests where idempotency_key=$1',[idem])
    assert.equal(saved.status,'done');assert.equal(saved.http_status,201);assert.deepEqual(saved.response,initial.body)
    assert.ok(saved.expires_at.getTime()>=time+24*3600000)
    const replay=await claim(b,T.main,K.a,idem)
    assert.deepEqual(replay,{kind:'replay',apiKeyId:K.a,...initial})
    await reject(claim({...b,actorName:'Иной отпечаток'},T.main,K.a,idem),'idempotency_conflict')
    await status(T.main,'Завершен')
    assert.deepEqual(await store.authorizeReplay(who(U.view),T.main,replay),initial)
    await reject(store.authorizeReplay(who(U.b),T.main,replay),'tender_not_found')
    await reject(store.authorizeReplay(who(U.blocked),T.main,replay),'actor_unknown')
    await status(T.main,'Подготовка ВОР')
    const link=(await tender(T.main)).vors[0]
    assert.equal(link.kind,'linked');assert.equal(link.actuality,'not_released');assert.equal(link.link.lastSeenToken,data.contentToken)
    assert.doesNotMatch(JSON.stringify(link),/priceToken|unitPrice|payload|rows/)
  })

  it('более новый 200 с тем же токеном: берём проверенный снимок победителя для базиса, не перезаписываем его',async()=>{
    const incoming=source(1),body=bodyFor(incoming),c=await claim(body,T.fail)
    const oldChecked=tick()
    const winner={...incoming,name:'Новое имя без изменения токена',priceToken:TOKEN('e')}
    assert.equal(await pollSave(winner),true)
    const before=await one('select checked_at,payload_sha256 from osp_private.estimat_live_sources where source_vor_id=$1',[incoming.vorId])
    const r=await attach(T.fail,body,incoming,c,{checkedAt:oldChecked})
    assert.equal(r.httpStatus,201)
    const l=await one('select source_name,start_basis_id from osp_private.estimat_vor_links where id=$1',[r.body.linkId])
    const b=await one('select source_name,price_token from osp_private.estimat_vor_bases where id=$1',[l.start_basis_id])
    assert.equal(l.source_name,winner.name);assert.equal(b.source_name,winner.name);assert.equal(b.price_token,winner.priceToken)
    assert.deepEqual(await one('select checked_at,payload_sha256 from osp_private.estimat_live_sources where source_vor_id=$1',[incoming.vorId]),before)
    assert.ok(!JSON.stringify(r.body).includes(winner.priceToken))
  })

  it('проигравший upsert: другой токен/отказы/архив/порча победителя не порождают ложный конфликт или ссылку',async()=>{
    const incoming=source(1),body=bodyFor(incoming)
    for(const [kind,error] of [
      ['different','source_changed'],['not_found','source_not_found'],['selection_unknown','source_selection_unknown'],
      ['forbidden','estimat_unavailable'],['error','estimat_unavailable'],['archived','source_archived'],
      ['corrupt','estimat_unavailable'],
    ]) {
      assert.equal(await pollSave(incoming),true)
      const oldChecked=tick(),c=await claim(body,T.procedure)
      if(kind==='different') await pollSave({...incoming,contentToken:TOKEN('d')})
      else if(kind==='archived') await pollSave({...incoming,archived:true})
      else if(kind==='corrupt') {
        await pollSave(incoming)
        await internal("update osp_private.estimat_live_sources set name='Несогласованная шапка' where source_vor_id=$1",[incoming.vorId])
      } else await liveStore.markFailure(pollTarget(incoming),{
        status:kind,errorCode:kind,checkedAt:tick(),intervalSec:60,
      })
      const before=await counts(),winner=await one('select status,checked_at,content_token,payload_sha256 from osp_private.estimat_live_sources where source_vor_id=$1',[incoming.vorId])
      await assert.rejects(attach(T.procedure,body,incoming,c,{checkedAt:oldChecked}),e=>
        e.code===error&&(kind!=='different'||e.details?.contentToken===TOKEN('d')))
      assert.equal(await store.releaseClaim(c),true)
      assert.deepEqual(await counts(),before)
      assert.deepEqual(await one('select status,checked_at,content_token,payload_sha256 from osp_private.estimat_live_sources where source_vor_id=$1',[incoming.vorId]),winner)
    }
    assert.equal(await pollSave(incoming),true)
    // Обычная маленькая синтетика больше заданного границы сжатых байт; сам драйвер не получает payload.
    const oldChecked=tick(),c=await claim(body,T.procedure)
    await pollSave(incoming)
    const oversized=Buffer.alloc(70000,7)
    await internal('update osp_private.estimat_live_sources set payload=$2,payload_sha256=$3 where source_vor_id=$1',
      [incoming.vorId,oversized,createHash('sha256').update(oversized).digest('hex')])
    let sawBound=false
    const boundedDb={...db,write:(w,fn)=>db.write(w,tx=>fn({...tx,query:async(sql,args)=>{
      const r=await tx.query(sql,args)
      if(sql.includes('as "payloadLength"')&&sql.includes('for update')) {
        sawBound=true;assert.equal(args[3],65636);assert.equal(r.rows[0].payload,null)
      }
      return r
    }}))}
    const bounded=createEstimatIntegrationStore({db:boundedDb,liveStore,now:()=>time,maxBytes:100,publicOrigin:ORIGIN,isReadOnly:()=>false})
    await reject(bounded.attachLink(who(U.a),T.procedure,body,{data:incoming,etag:ETAG,checkedAt:oldChecked,
      apiKeyId:K.a,claim:c,correlationId:COR,actorSub:SUB}),'estimat_unavailable')
    assert.equal(sawBound,true);await store.releaseClaim(c)
    assert.equal(await pollSave(incoming),true)
  })

  it('публикация исторического выпуска и КП не меняются при no-op same-source, дубликат другого слота запрещён',async()=>{
    const l=initial.body.linkId,s=initial.body.targetVorId,data=source(1),basis=buildEstimatBasis(data),rb=id(700),r=id(701),doc=id(702)
    await db.write(null,async tx=>{
      await tx.query(`insert into osp_private.estimat_vor_bases(id,link_id,kind,content_token,price_token,hash_schema_version,
        source_name,source_archived,source_deletion_marked,filters,rows,reviewed_by)
        values($1,$2,'release',$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11)`,
      [rb,l,basis.contentToken,basis.priceToken,basis.hashSchemaVersion,basis.sourceName,basis.sourceArchived,basis.sourceDeletionMarked,
        JSON.stringify(basis.filters),JSON.stringify(basis.rows),U.a])
      await tx.query("insert into osp_private.estimat_vor_releases(id,slot_id,link_id,seq,content_token,generator_version,created_by) values($1,$2,$3,1,$4,'v1',$5)",[r,s,l,data.contentToken,U.a])
      await tx.query("update osp_private.estimat_vor_releases set status='ready',basis_id=$2,s3_key=$3,file_sha256=$4,file_size=10,snapshot_sha256=$4 where id=$1",
        [r,rb,'estimat-releases/'+T.main+'/'+s+'/'+r+'.xlsx','a'.repeat(64)])
      await tx.query('update osp_private.tender_vor_slots set version_group_id=id where id=$1',[s])
      await tx.query("insert into public.s3_documents(id,owner_type,owner_id,s3_key,file_name,doc_category,version_group_id) values($1,'tender',$2,'released','Выпуск.xlsx','vor_statement',$3)",[doc,T.main,s])
      await tx.query('update osp_private.estimat_vor_releases set published_at=now(),published_by=$2,s3_document_id=$3 where id=$1',[r,U.a,doc])
      await tx.query('update osp_private.estimat_vor_links set last_release_id=$2 where id=$1',[l,r])
      await tx.query("insert into osp_private.estimat_kp_basis(tender_id,counterparty_id,slot_id,release_id,source,recorded_by) values($1,$2,$3,$4,'staff_upload',$5)",[T.main,CP,s,r,U.a])
    })
    const before=await counts()
    const b=bodyFor(data,s,initial.body.targetVersion)
    const oldChecked=tick()
    assert.equal(await liveStore.markNotModified(pollTarget(data),{checkedAt:tick(),intervalSec:60,etag:ETAG}),true)
    const newer=await one('select checked_at,payload_sha256 from osp_private.estimat_live_sources where source_vor_id=$1',[data.vorId])
    const result=await execute(T.main,b,data,{checkedAt:oldChecked})
    assert.equal(result.httpStatus,200);assert.equal(result.body.linkId,l);assert.equal(result.body.targetVersion,initial.body.targetVersion)
    assert.equal(result.body.actuality,'actual');assert.equal(result.body.replaced,null)
    assert.deepEqual(await counts(),before)
    assert.deepEqual(await one('select checked_at,payload_sha256 from osp_private.estimat_live_sources where source_vor_id=$1',[data.vorId]),newer)
    assert.equal((await one('select last_release_id from osp_private.estimat_vor_links where id=$1',[l])).last_release_id,r)
    await reject(store.preflightAttach(who(U.a),T.main,bodyFor(data)),'source_already_linked')
    assert.equal((await tender(T.main)).vors.length,1,'опубликованная книга линии слота не дублирует слот')
  })

  it('ключ replay проверяется повторно; ротация не привязана к ключу создания связи, отзыв/истечение дают 401',async()=>{
    const t=id(970),data=source(11)
    await internal("insert into public.tenders(id,object_id,work_description,status) values($1,$2,'Ротация','Подготовка ВОР')",[t,O.a])
    const original=await execute(t,bodyFor(data),data,{key:K.origin})
    const b=bodyFor(data,original.body.targetVorId,original.body.targetVersion),idem=id(++serial)
    const saved=await execute(t,b,data,{key:K.rotate,idem})
    const replay=await claim(b,t,K.rotate,idem)
    assert.equal(replay.apiKeyId,K.rotate)
    await internal('update osp_private.api_keys set revoked_at=now() where id=$1',[K.origin])
    assert.deepEqual(await store.authorizeReplay(who(U.view),t,replay),saved)
    await internal('update osp_private.api_keys set revoked_at=now() where id=$1',[K.rotate])
    await reject(store.authorizeReplay(who(U.view),t,replay),'api_key_invalid')
    const idem2=id(++serial)
    await execute(t,b,data,{key:K.expiring,idem:idem2})
    const expiring=await claim(b,t,K.expiring,idem2)
    await internal("update osp_private.api_keys set expires_on='2000-01-01' where id=$1",[K.expiring])
    await reject(store.authorizeReplay(who(U.view),t,expiring),'api_key_invalid')
  })

  it('материализация одиночной книги и группы; гонка обычной группировки не создаёт второй слот',async()=>{
    const d=source(2)
    manual=await execute(T.manual,bodyFor(d,D.single,'0'),d)
    assert.equal(manual.httpStatus,201);assert.equal(manual.body.targetVorId,D.single)
    assert.equal((await one('select version_group_id from public.s3_documents where id=$1',[D.single])).version_group_id,D.single)
    assert.equal((await one('select s3_key from public.s3_documents where id=$1',[D.single])).s3_key,'single')
    const g=source(3),gr=await execute(T.manual,bodyFor(g,D.group,'0'),g)
    assert.equal(gr.body.targetVorId,D.group)
    assert.equal((await one('select name from osp_private.tender_vor_slots where id=$1',[D.group])).name,'Последняя')
    const vs=(await tender(T.manual)).vors
    assert.equal(vs.filter(v=>v.targetVorId===D.single).length,1)
    assert.equal(vs.filter(v=>v.targetVorId===D.group).length,1)
    const race=source(4),rb=bodyFor(race,D.race,'0')
    await store.preflightAttach(who(U.a),T.manual,rb)
    await internal('update public.s3_documents set version_group_id=$2 where id=$1',[D.race,D.raceGroup])
    const before=await counts()
    await reject(execute(T.manual,rb,race),'target_version_conflict')
    assert.deepEqual(await counts(),before)
    assert.equal((await one('select version_group_id from public.s3_documents where id=$1',[D.race])).version_group_id,D.raceGroup)
  })

  it('замена требует подтверждения, конкурентная версия допускает один COMMIT; предыдущий выпуск и КП на месте',async()=>{
    const slot=initial.body.targetVorId,ver=initial.body.targetVersion,first=source(5),second=source(6)
    await assert.rejects(store.preflightAttach(who(U.a),T.main,bodyFor(first,slot,ver)),
      e=>e.code==='replace_confirmation_required'&&e.details.linkId===initial.body.linkId&&e.details.linkedByName==='Сотрудник А')
    const b1=bodyFor(first,slot,ver,true),b2=bodyFor(second,slot,ver,true)
    await store.preflightAttach(who(U.a),T.main,b1);await store.preflightAttach(who(U.a),T.main,b2)
    const c1=await claim(b1),c2=await claim(b2)
    const r=await Promise.allSettled([attach(T.main,b1,first,c1),attach(T.main,b2,second,c2)])
    assert.equal(r.filter(x=>x.status==='fulfilled').length,1)
    assert.equal(r.find(x=>x.status==='rejected').reason.code,'target_version_conflict')
    latest=r.find(x=>x.status==='fulfilled').value
    await store.releaseClaim(c1);await store.releaseClaim(c2)
    assert.equal(latest.httpStatus,200);assert.equal(latest.body.actuality,'not_released')
    assert.deepEqual(latest.body.replaced,{linkId:initial.body.linkId,sourceVorId:source(1).vorId})
    const old=await one('select state,end_reason,last_release_id from osp_private.estimat_vor_links where id=$1',[initial.body.linkId])
    assert.deepEqual(old,{state:'ended',end_reason:'replaced',last_release_id:id(701)})
    assert.equal((await one('select count(*)::int as n from osp_private.estimat_vor_links where slot_id=$1 and state<>\'ended\'',[slot])).n,1)
    assert.equal((await one('select count(*)::int as n from osp_private.estimat_kp_basis where release_id=$1',[id(701)])).n,1)
    assert.equal((await one('select price::text as price from public.tender_counterparty_proposals where tender_id=$1',[T.main])).price,'54321')
    assert.equal((await one('select s3_key from public.s3_documents where id=$1',[id(702)])).s3_key,'released')
  })

  it('несовпадающий/архивный DTO, отзыв ключа после claim и read-only не оставляют частичных изменений',async()=>{
    const d=source(7),b=bodyFor(d),before=await counts()
    await reject(execute(T.fail,b,{...d,projectId:P.b}),'project_mismatch')
    await reject(execute(T.fail,b,{...d,contentToken:TOKEN('0')}),'source_changed')
    await reject(execute(T.fail,b,{...d,archived:true}),'source_archived')
    await reject(execute(T.fail,b,{...d,deletionMarked:true}),'source_archived')
    const unknown=await claim(b,T.fail)
    await reject(store.attachLink(null,T.fail,b,{data:d,etag:ETAG,checkedAt:tick(),apiKeyId:K.a,claim:unknown,correlationId:COR,actorSub:SUB}),'actor_unknown')
    assert.equal(await store.releaseClaim(unknown),true)
    const tinyLive=createEstimatLiveStore({db,now:()=>time,maxBytes:100,isReadOnly:()=>false})
    const tiny=createEstimatIntegrationStore({db,liveStore:tinyLive,now:()=>time,maxBytes:100,publicOrigin:ORIGIN,isReadOnly:()=>false})
    const tinyClaim=await claim(b,T.fail)
    await assert.rejects(tiny.attachLink(who(U.a),T.fail,b,{data:d,etag:ETAG,checkedAt:tick(),apiKeyId:K.a,claim:tinyClaim,correlationId:COR,actorSub:SUB}),
      e=>e.code==='source_too_large'&&e.details.limitBytes===100)
    assert.equal(await store.releaseClaim(tinyClaim),true)
    const c=await claim(b,T.fail,K.revocable)
    await internal('update osp_private.api_keys set revoked_at=now() where id=$1',[K.revocable])
    await reject(attach(T.fail,b,d,c),'api_key_invalid')
    await store.releaseClaim(c)
    const ro=await claim(b,T.fail)
    readOnly=true
    try {
      await reject(attach(T.fail,b,d,ro),'integration_disabled')
      await reject(claim(b,T.fail),'integration_disabled')
      await reject(store.unlink(who(U.a),manual.body.linkId,{expectedTargetVersion:manual.body.targetVersion,correlationId:COR}),'integration_disabled')
      assert.equal(await store.releaseClaim(ro),false)
    } finally {readOnly=false}
    assert.equal(await store.releaseClaim(ro),true)
    // Барьер переключился после успешного upsert кэша, до вставки связи: весь BEGIN откатывается.
    const late=await claim(b,T.fail)
    const lateStore=createEstimatIntegrationStore({db,liveStore:{writeContent:async(...args)=>{
      const ok=await liveStore.writeContent(...args);readOnly=true;return ok
    }},now:()=>time,publicOrigin:ORIGIN,isReadOnly:()=>readOnly})
    try {await reject(lateStore.attachLink(who(U.a),T.fail,b,{data:d,etag:ETAG,checkedAt:tick(),apiKeyId:K.a,claim:late,correlationId:COR,actorSub:SUB}),
      'integration_disabled')} finally {readOnly=false}
    assert.equal(await store.releaseClaim(late),true)
    assert.deepEqual(await counts(),before)
    // Даже после выполненного UPDATE done, но до возврата callback, переворот барьера
    // отменяет весь BEGIN. Записанный до этого чужой replay не меняем.
    const final=await claim(b,T.fail)
    const finalDb={...db,write:(w,fn)=>db.write(w,tx=>fn({...tx,query:async(sql,args)=>{
      const r=await tx.query(sql,args)
      if(sql.includes("set status='done'")&&sql.includes('integration_requests')) readOnly=true
      return r
    }}))}
    const finalStore=createEstimatIntegrationStore({db:finalDb,liveStore,now:()=>time,publicOrigin:ORIGIN,isReadOnly:()=>readOnly})
    try {await reject(finalStore.attachLink(who(U.a),T.fail,b,{data:d,etag:ETAG,checkedAt:tick(),apiKeyId:K.a,claim:final,correlationId:COR,actorSub:SUB}),
      'integration_disabled')} finally {readOnly=false}
    assert.equal((await one('select status from osp_private.integration_requests where idempotency_key=$1',[final.idempotencyKey])).status,'in_progress')
    assert.equal(await store.releaseClaim(final),true)
    assert.deepEqual(await counts(),before)
  })

  it('отказ при аудите откатывает кэш, связь, базис, слот, materialization и done; аренда освобождается отдельно',async()=>{
    const data=source(8),body=bodyFor(data,D.fail,'0'),before=await counts(),idem=id(++serial)
    const c=await claim(body,T.fail,K.a,idem)
    fixture.sql(`create function public.e6_test_audit_fail() returns trigger language plpgsql as $$ begin
      raise exception 'Тестовый отказ аудита'; end $$;
      create trigger e6_test_audit_fail before insert on public.tender_audit_log for each row execute function public.e6_test_audit_fail();`)
    try {await reject(attach(T.fail,body,data,c),'estimat_unavailable')} finally {
      fixture.sql('drop trigger e6_test_audit_fail on public.tender_audit_log; drop function public.e6_test_audit_fail()')
    }
    assert.deepEqual(await counts(),before)
    assert.equal((await one('select version_group_id from public.s3_documents where id=$1',[D.fail])).version_group_id,null)
    assert.equal((await one('select status from osp_private.integration_requests where idempotency_key=$1',[idem])).status,'in_progress')
    assert.equal(await store.releaseClaim(c),true)
    assert.equal(await one('select idempotency_key from osp_private.integration_requests where idempotency_key=$1',[idem]),undefined)
  })

  it('смена объекта скрывает чужой slot/replay; смена проекта оставляет frozen linked, staff unlink сохраняет историю',async()=>{
    const slot=latest.body.targetVorId
    enabled(O.b,true)
    const wrongTriple={...source(1),projectId:P.b,estimateId:id(909)}
    const before=await counts()
    await reject(execute(T.b,bodyFor(wrongTriple),wrongTriple,{user:U.b}),'project_mismatch')
    assert.deepEqual(await counts(),before)
    await internal('update public.tenders set object_id=$2 where id=$1',[T.main,O.b])
    assert.deepEqual((await tender(T.main,P.b,U.b)).vors,[])
    await reject(store.authorizeReplay(who(U.b),T.main,{kind:'replay',apiKeyId:K.a,...latest}),'tender_not_found')
    const journal=await select("select old_value,new_value,description,changed_by_name,changed_by_role from public.tender_audit_log where tender_id=$1 and event_type like 'estimat_vor_%'",[T.main])
    assert.ok(journal.length>=2)
    assert.ok(journal.every(j=>j.old_value===null&&j.new_value===null&&j.changed_by_name==='Сотрудник А'))
    const printed=JSON.stringify(journal)
    for(const hidden of [initial.body.linkId,initial.body.targetVorId,initial.body.sourceContentToken,latest.body.linkId,COR,'Чужое имя из тела']) assert.ok(!printed.includes(hidden))
    await reject(store.preflightAttach(who(U.b),T.main,bodyFor(source(9,{projectId:P.b}),slot,latest.body.targetVersion,true)),'tender_not_found')
    await internal('update public.tenders set object_id=$2 where id=$1',[T.main,O.a])
    binding(O.a,P.new);enabled(O.a,true)
    const frozen=(await tender(T.main,P.new)).vors[0]
    assert.equal(frozen.kind,'linked');assert.equal(frozen.link.linkId,latest.body.linkId)
    assert.equal(frozen.actuality,'unknown');assert.equal(frozen.link.lastSeenToken,null)
    await reject(store.preflightAttach(who(U.a),T.main,bodyFor(source(10,{projectId:P.new}),slot,latest.body.targetVersion)), 'replace_confirmation_required')
    await reject(store.unlink(who(U.view),latest.body.linkId,{expectedTargetVersion:latest.body.targetVersion,correlationId:COR}),'actor_forbidden')
    await reject(store.unlink(who(U.a),latest.body.linkId,{expectedTargetVersion:'999',correlationId:COR}),'target_version_conflict')
    const out=await store.unlink(who(U.a),latest.body.linkId,{expectedTargetVersion:latest.body.targetVersion,correlationId:COR})
    assert.equal(out.state,'ended');assert.equal(out.endReason,'unlinked');assert.notEqual(out.targetVersion,latest.body.targetVersion)
    assert.equal((await tender(T.main,P.new)).vors[0].kind,'manual')
    assert.equal((await one('select count(*)::int as n from osp_private.estimat_kp_basis where release_id=$1',[id(701)])).n,1)
    binding(O.a,P.a);enabled(O.a,true)
  })

  it('replay замены не выдаёт старый captured link, когда тот же actor потерял его охват, хотя новый ему виден',async()=>{
    const t=id(960),old=source(13),next=source(14,{projectId:P.b,estimateId:id(961)})
    await internal("insert into public.tenders(id,object_id,work_description,status) values($1,$2,'Смена объекта','Подготовка ВОР')",[t,O.a])
    const first=await execute(t,bodyFor(old),old)
    await internal('update public.tenders set object_id=$2 where id=$1',[t,O.b])
    await internal('update public.user_roles set object_ids=$2::uuid[] where user_id=$1',[U.a,[O.a,O.b]])
    try {
      const b=bodyFor(next,first.body.targetVorId,first.body.targetVersion,true),idem=id(++serial)
      const replaced=await execute(t,b,next,{idem})
      const replay=await claim(b,t,K.a,idem)
      assert.deepEqual(await store.authorizeReplay(who(U.a),t,replay),replaced)
      await internal('update public.user_roles set object_ids=$2::uuid[] where user_id=$1',[U.a,[O.b]])
      // Новая связь доступна тому же actor, прежняя — нет. Один доступ не разрешает весь replay.
      assert.equal((await db.read(who(U.a),async tx=>(await tx.query('select osp_private.estimat_inbound_replay_allowed($1,$2) as ok',
        [t,replaced.body.linkId])).rows[0].ok)),true)
      await reject(store.authorizeReplay(who(U.a),t,replay),'tender_not_found')
    } finally { await internal('update public.user_roles set object_ids=$2::uuid[] where user_id=$1',[U.a,[O.a]]) }
  })

  it('уборка ограничена истёкшими записями и лимитом; неизрасходованная аренда/сохранённый ответ остаются',async()=>{
    const oldDone=id(950),oldClaim=id(951)
    // Только синтетическое прошлое: на INSERT готового ответа сторож справедливо отсчитывает сутки от настоящего.
    fixture.sql(`alter table osp_private.integration_requests disable trigger estimat_request_guard;
      insert into osp_private.integration_requests(api_key_id,idempotency_key,route,request_sha256,status,http_status,response,
        correlation_id,created_at,expires_at)
      values(${q(K.a)},${q(oldDone)},'vor-links',${q('a'.repeat(64))},'done',201,'{}',${q(COR)},now()-interval '3 days',now()-interval '2 days');
      alter table osp_private.integration_requests enable trigger estimat_request_guard;
      insert into osp_private.integration_requests(api_key_id,idempotency_key,route,request_sha256,correlation_id,created_at,claimed_until,expires_at)
      values(${q(K.a)},${q(oldClaim)},'vor-links',${q('b'.repeat(64))},${q(COR)},now()-interval '2 days',now()-interval '36 hours',now()-interval '1 day');`)
    const live=await claim(bodyFor(source(12)),T.fail)
    const n=(await one('select count(*)::int as n from osp_private.integration_requests')).n
    assert.equal(await store.cleanupRequests({limit:1}),1)
    assert.equal((await one('select count(*)::int as n from osp_private.integration_requests')).n,n-1)
    assert.equal(await store.cleanupRequests({limit:1}),1)
    assert.equal(await store.cleanupRequests({limit:500}),0)
    assert.equal((await one('select status from osp_private.integration_requests where idempotency_key=$1',[live.idempotencyKey])).status,'in_progress')
    assert.equal(await store.releaseClaim(live),true)
  })

  it('rollback снимает только функции, сохранённые ответы/связи/книги остаются; повтор восстанавливает',async()=>{
    const before=await counts(),requests=(await one('select count(*)::int as n from osp_private.integration_requests')).n
    assert.doesNotMatch(fixture.sql(read(backup)),/^FAIL/m)
    fixture.pgdb.exec(`SET ROLE ${OWNER};\n${read(rollback)}`)
    fixture.pgdb.exec(`SET ROLE ${OWNER};\n${read(rollback)}`)
    assert.match(fixture.sql(read(check)),/^FAIL/m)
    assert.deepEqual(await counts(),before)
    assert.equal((await one('select count(*)::int as n from osp_private.integration_requests')).n,requests)
    await reject(list(),'integration_disabled')
    fixture.applyFile(ya(E6));assert.doesNotMatch(fixture.sql(read(check)),/^FAIL/m)
    assert.deepEqual(await counts(),before)
    assert.ok((await list()).items.length>0)
  })

  it('Э6b: настоящий HTTP+ключ+identity+PG core, create/replace/replay и У6 образцы успеха',async()=>{
    const object=id(980),offObject=id(981),project=id(982),offProject=id(983),actor=id(984),subject=id(985),contractorSub=id(986)
    const tender=id(987),keyId=id(988),rateKeyId=id(989),secret='osp_est_'+'z'.repeat(43),rateSecret='synthetic-rate-only'
    const issuer='https://issuer.example.invalid/realms/synthetic',first=source(80,{projectId:project}),second=source(81,{projectId:project})
    // Только нужная часть реальной таблицы identity и её закрытая policy;
    // заготовка signal-db намеренно не содержит сессий/паролей/входа.
    const identitySql=read(ya('20270112_keycloak_identity'))
    const linksDdl=identitySql.slice(identitySql.indexOf('CREATE TABLE IF NOT EXISTS osp_auth.identity_links'),identitySql.indexOf('CREATE TABLE IF NOT EXISTS osp_auth.identity_requests'))
    fixture.sql(`create table auth.users(id uuid primary key,email text not null);
      alter table auth.users enable row level security; alter table auth.users force row level security;
      create policy osp_internal on auth.users for all using ((select osp_private.bypass())) with check ((select osp_private.bypass()));
      create schema osp_auth;${linksDdl}
      alter table osp_auth.identity_links enable row level security; alter table osp_auth.identity_links force row level security;
      create policy osp_auth_only on osp_auth.identity_links for all to public using (current_setting('application_name',true)='osp:auth')
        with check (current_setting('application_name',true)='osp:auth');
      insert into auth.users(id,email) values(${q(actor)},'actor@example.invalid'),(${q(U.contractor)},'contractor@example.invalid');
      insert into public.objects(id,name,address) values(${q(object)},'Синтетический объект','Тест'),(${q(offObject)},'Выключенный объект','Тест');
      insert into public.user_roles(user_id,role,full_name,is_approved,is_blocked,object_ids) values
        (${q(actor)},'edit','Сотрудник теста',true,false,array[${q(object)},${q(offObject)}]::uuid[]);
      insert into public.tenders(id,object_id,work_description,status,public_tender_number,tender_type) values
        (${q(tender)},${q(object)},'Синтетический тендер','Идет тендерная процедура',999,'main');
      insert into public.s3_documents(id,owner_type,owner_id,s3_key,file_name,doc_category) values
        (${q(id(990))},'tender',${q(tender)},'synthetic-file','Ручная ВОР.xlsx','vor_statement');
      insert into osp_private.api_keys(id,name,key_prefix,key_hash,scopes) values
        (${q(keyId)},'Синтетический EstiMat',${q(secret.slice(0,16))},${q(hashKey(secret))},array['estimat']),
        (${q(rateKeyId)},'Синтетические расценки','test',${q(hashKey(rateSecret))},array['kp']);
      set application_name='osp:auth';
      insert into osp_auth.identity_links(issuer,subject,user_id,source) values
        (${q(issuer)},${q(subject)},${q(actor)},'link_file'),(${q(issuer)},${q(contractorSub)},${q(U.contractor)},'link_file');`)
    binding(object,project);enabled(object,true);binding(offObject,offProject)
    fixture.applyFile(ya('20270322_estimat_price_access'))
    const identity=createIdentity({db,issuer,linkByEmail:true})
    const apiKeys=createApiKeyStore({db,isReadOnly:()=>false,source:'env',envEntries:[{key:secret,resources:['kp']}]})
    const calls=[],hash='a'.repeat(64),sources=new Map([first,second].map(d=>[d.vorId,d]))
    const fake=createServer((req,res)=>{
      const u=new URL(req.url,'http://127.0.0.1');calls.push({path:u.pathname,query:u.search,etag:req.headers['if-none-match']})
      res.setHeader('content-type','application/json')
      if(u.pathname.endsWith('/capabilities'))return res.end(JSON.stringify({data:{role:'engineer',scopes:ESTIMAT_LIVE_SCOPES,projectId:null,expiresAt:null,apiVersion:'1.32.0',contractSha256:hash}}))
      if(u.pathname.endsWith('/openapi.json')){res.setHeader('x-contract-sha256',hash);return res.end(JSON.stringify({info:{version:'1.32.0'},paths:{'/vors/{id}/content':{get:{}}}}))}
      const data=sources.get(u.pathname.split('/').at(-2))
      assert.ok(data);assert.equal(u.searchParams.get('expectedToken'),data.contentToken);assert.equal(req.headers['if-none-match'],undefined)
      res.setHeader('etag',ETAG);res.end(JSON.stringify({data}))
    })
    await new Promise((resolve,reject)=>{fake.once('error',reject);fake.listen(0,'127.0.0.1',resolve)})
    let now=Date.now()
    const runtime=createEstimatRuntime({db,config:{live:true,inbound:true,token:'estm_example.synthetic-e6-pg',baseUrl:'http://127.0.0.1:'+fake.address().port},
      deps:{now:()=>now,estimatClient:{allowLoopback:true,sleep:async ms=>{now+=ms}}}})
    const live=createEstimatLiveStore({db,now:()=>now,isReadOnly:()=>false})
    runtime.integration=createEstimatIntegrationStore({db,liveStore:live,now:()=>now,publicOrigin:ORIGIN,isReadOnly:()=>false})
    const app=Fastify({logger:false}),limiters={...Object.fromEntries(['authFail','estimatInboundRead','estimatInboundWrite','estimatRefresh'].map(n=>[n,createRateLimit({max:100,windowMs:60_000})]))}
    installAccess(app,{authenticate:async(req,reply)=>{
      if(req.headers.authorization!=='Bearer staff-test'){reply.code(401).send({error:'Нет входа'});return null}
      return{user:{id:actor},who:{userId:actor,email:'actor@example.invalid'}}
    },limiters,openRoutes:OPEN_ROUTES,userStatus:{get:async()=>({role:'edit',is_approved:true,is_blocked:false,counterparty_id:null})}})
    registerEstimatIntegration(app,{estimat:runtime,identity,issuer,publicOrigin:ORIGIN,apiKeys,limiters,isReadOnly:()=>false,newPortal:true})
    const listUrl=p=>ESTIMAT_LIST_URL+'?estimatProjectId='+p+'&active=true',postUrl=ESTIMAT_LIST_URL+'/'+tender+'/vor-links'
    const h=(idem=id(993),corr=COR,sub=subject)=>({authorization:'Bearer '+secret,'x-actor-kc-sub':sub,'idempotency-key':idem,'x-correlation-id':corr})
    const capture=async(name,about,req)=>{const r=await app.inject(req);captureTenderSample(name,about,req,r);return r}
    try{
      await app.ready();await runtime.capability.refresh()
      assert.equal(runtime.capability.active(),true);assert.equal(runtime.capability.inboundSchemaReady(),true)
      const created=await capture('post-created','Реальное создание связи в PostgreSQL: сохранены кэш и стартовый базис.',{method:'POST',url:postUrl,headers:h(),payload:bodyFor(first)})
      assert.equal(created.statusCode,201,created.body);const a=created.json();assert.equal(a.actuality,'not_released');assert.equal(a.replaced,null)
      const replay201=await capture('post-replay-created','Повтор того же запроса: сохранённый ответ и исходный 201.',{method:'POST',url:postUrl,headers:h(id(993),id(994)),payload:bodyFor(first)})
      assert.equal(replay201.statusCode,201,replay201.body);assert.deepEqual(replay201.json(),a)
      const replacement=bodyFor(second,a.targetVorId,a.targetVersion,true)
      const confirm=await capture('post-refusal-replace_confirmation_required','Реальный занятый слот: замена другого источника не подтверждена.',
        {method:'POST',url:postUrl,headers:h(id(991),id(992)),payload:{...replacement,replaceConfirmed:false}})
      assert.equal(confirm.statusCode,409,confirm.body);assert.equal(confirm.json().error,'replace_confirmation_required');assert.equal(confirm.json().details.linkId,a.linkId)
      const stale=await capture('post-refusal-target_version_conflict','Реальный занятый слот и устаревший непрозрачный токен версии.',
        {method:'POST',url:postUrl,headers:h(id(992),id(991)),payload:{...replacement,expectedTargetVersion:'stale-version'}})
      assert.equal(stale.statusCode,409,stale.body);assert.equal(stale.json().error,'target_version_conflict');assert.equal(stale.json().details.currentTargetVersion,a.targetVersion)
      const replaced=await capture('post-replaced','Реальная подтверждённая замена источника, старый link завершён.',{method:'POST',url:postUrl,headers:h(id(995),id(996)),payload:replacement})
      assert.equal(replaced.statusCode,200,replaced.body);const b=replaced.json();assert.deepEqual(b.replaced,{linkId:a.linkId,sourceVorId:first.vorId})
      const replay200=await capture('post-replay-replaced','Повтор замены: исходный 200 и сохранённое тело.',{method:'POST',url:postUrl,headers:h(id(995),id(997)),payload:replacement})
      assert.equal(replay200.statusCode,200,replay200.body);assert.deepEqual(replay200.json(),b)
      assert.equal(calls.filter(c=>c.path.endsWith('/content')).length,2,'replay не читает EstiMat')
      for(const [name,p,state] of [['get-bound',project,'bound'],['get-not-bound',id(998),'not_bound'],['get-disabled',offProject,'disabled']]){
        const r=await capture(name,'Реальная привязка и охват в PostgreSQL.',{method:'GET',url:listUrl(p),headers:h()})
        assert.equal(r.statusCode,200,r.body);assert.equal(r.json().binding.state,state)
        assert.doesNotMatch(r.body,/priceToken|unitPrice|counterparty|apiKeyId/)
        if(state==='bound'){
          const item=r.json().items.find(t=>t.tenderId===tender)
          assert.ok(item.vors.some(v=>v.kind==='linked'&&v.link.linkedByName==='Сотрудник теста'))
          assert.ok(item.vors.some(v=>v.kind==='manual'&&v.link===null&&v.actuality===null))
        }else assert.deepEqual(r.json().items,[])
        assert.doesNotMatch(r.body,/division/i,'без миграции 20270417 — прежний ответ')
      }
      // Тот же обработчик после миграции 20270417: справочник и код подразделения.
      const extra=[id(1020),id(1021)]
      await internal("update public.tenders set vor_division='monolith' where id=$1",[tender])
      await internal(`insert into public.tenders(id,object_id,work_description,status,public_tender_number,vor_division,created_at) values
        ($1,$3,'Отделочные работы','Подготовка ВОР',998,'finishing','2026-12-02T09:00:00Z'),($2,$3,'Без подразделения','Подведение итогов',997,null,'2026-12-01T09:00:00Z')`,[...extra,object])
      fixture.applyFile(ya(DIV))
      try {
        const r=await capture('get-bound-divisions','Список после миграции 20270417: справочник divisions и division у тендера.',{method:'GET',url:listUrl(project),headers:h()})
        assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().divisions,DIVISIONS)
        assert.deepEqual(r.json().items.map(t=>[t.tenderId,t.division]),[[tender,'monolith'],[extra[0],'finishing'],[extra[1],null]])
      } finally {
        fixture.sql(read(divRollback));await internal('delete from public.tenders where id=any($1::uuid[])',[extra])
      }
      const bad=await app.inject({method:'GET',url:listUrl(project),headers:{...h(),authorization:'Bearer '+rateSecret}})
      assert.equal(bad.statusCode,401);assert.equal(bad.json().error,'api_key_invalid')
      const contractor=await app.inject({method:'GET',url:listUrl(project),headers:h(id(993),COR,contractorSub)})
      assert.equal(contractor.statusCode,403);assert.equal(contractor.json().error,'actor_forbidden')
      assert.equal((await db.read(null,async tx=>{await tx.mark('auth');return(await tx.query('select last_login_at from osp_auth.identity_links where issuer=$1 and subject=$2',[issuer,subject])).rows[0].last_login_at})),null)
      // Удаление identity уже захватило строку, но ещё не закоммитилось:
      // начальные read-only lookup/preflight видят прежнее сопоставление.
      // Финальный attach обязан ждать FOR SHARE и отказать после удаления.
      const third=source(82,{projectId:project});sources.set(third.vorId,third)
      const beforeRace=await counts(), deleted=deferred(), allowDelete=deferred()
      const deleting=db.write(null,async tx=>{
        await tx.mark('auth');await tx.query('delete from osp_auth.identity_links where issuer=$1 and subject=$2',[issuer,subject])
        deleted.resolve();await allowDelete.promise
      })
      await deleted.promise
      const pending=app.inject({method:'POST',url:postUrl,headers:h(id(999),id(998)),payload:bodyFor(third)})
      try {
        let waiting=false
        for(let i=0;i<150&&!waiting;i++){
          waiting=(await one("select exists(select 1 from pg_stat_activity where pid<>pg_backend_pid() and wait_event_type='Lock' and query ilike '%identity_links%for share%') as waiting")).waiting
          if(!waiting)await new Promise(resolve=>setTimeout(resolve,10))
        }
        assert.equal(waiting,true,'финальная транзакция ждёт строку identity, а не полагается на начальный lookup')
        allowDelete.resolve();await deleting
        const refused=await pending
        assert.equal(refused.statusCode,403,refused.body);assert.equal(refused.json().error,'actor_unknown')
        assert.deepEqual(await counts(),beforeRace)
        const noReplay=await app.inject({method:'POST',url:postUrl,headers:h(id(995),COR),payload:replacement})
        assert.equal(noReplay.statusCode,403);assert.equal(noReplay.json().error,'actor_unknown')
      } finally {
        allowDelete.resolve();await deleting.catch(()=>{});await pending.catch(()=>{})
        await db.write(null,async tx=>{await tx.mark('auth');await tx.query(`insert into osp_auth.identity_links(issuer,subject,user_id,source)
          values($1,$2,$3,'link_file') on conflict do nothing`,[issuer,subject,actor])})
      }
      // Изменение роли уже захватило строку: первоначальное чтение видит
      // прежнего активного сотрудника, но запись обязана дождаться отзыва.
      const roleRevoked=deferred(),allowRoleRevoke=deferred()
      const revokeRole=db.write(null,async tx=>{
        await tx.query('update public.user_roles set is_blocked=true,is_approved=false where user_id=$1',[actor])
        roleRevoked.resolve();await allowRoleRevoke.promise
      })
      await Promise.race([roleRevoked.promise,revokeRole])
      const blocked=app.inject({method:'POST',url:postUrl,headers:h(id(1010)),payload:bodyFor(third)})
      try {
        let waiting=false
        for(let i=0;i<150&&!waiting;i++){
          waiting=(await one("select exists(select 1 from pg_stat_activity where pid<>pg_backend_pid() and wait_event_type='Lock' and query ilike '%user_roles%for share of r%') as waiting")).waiting
          if(!waiting)await new Promise(resolve=>setTimeout(resolve,10))
        }
        assert.equal(waiting,true,'attach ждёт актуальную строку роли')
        allowRoleRevoke.resolve();await revokeRole
        const r=await blocked;assert.equal(r.statusCode,403,r.body);assert.equal(r.json().error,'actor_unknown')
        assert.deepEqual(await counts(),beforeRace)
      } finally {
        allowRoleRevoke.resolve();await revokeRole.catch(()=>{});await blocked.catch(()=>{})
        await internal('update public.user_roles set is_blocked=false,is_approved=true where user_id=$1',[actor])
      }
      // Противоположный порядок: команда уже удерживает роль при кодировании
      // кэша. Отзыв охвата не может завершиться раньше её COMMIT.
      const fourth=source(83,{projectId:project});sources.set(fourth.vorId,fourth)
      const codecEntered=deferred(),codecRelease=deferred(),originalWriteContent=live.writeContent
      let scopeChange
      live.writeContent=async (...args)=>{codecEntered.resolve();await codecRelease.promise;return originalWriteContent(...args)}
      const command=app.inject({method:'POST',url:postUrl,headers:h(id(1011)),payload:bodyFor(fourth)})
      try {
        await Promise.race([codecEntered.promise,command.then(r=>assert.fail('Команда завершилась до кодека: '+r.statusCode))])
        scopeChange=internal("update public.user_roles set object_ids='{}'::uuid[] where user_id=$1",[actor])
        let waiting=false
        for(let i=0;i<150&&!waiting;i++){
          waiting=(await one("select exists(select 1 from pg_stat_activity where pid<>pg_backend_pid() and wait_event_type='Lock' and query ilike 'update public.user_roles set object_ids%') as waiting")).waiting
          if(!waiting)await new Promise(resolve=>setTimeout(resolve,10))
        }
        assert.equal(waiting,true,'отзыв охвата ждёт окончания команды')
        codecRelease.resolve();const r=await command;assert.equal(r.statusCode,201,r.body)
        await scopeChange
        const deniedReplay=await app.inject({method:'POST',url:postUrl,headers:h(id(1011)),payload:bodyFor(fourth)})
        assert.equal(deniedReplay.statusCode,404,deniedReplay.body);assert.equal(deniedReplay.json().error,'tender_not_found')
      } finally {
        codecRelease.resolve();await command.catch(()=>{});await scopeChange?.catch(()=>{})
        live.writeContent=originalWriteContent
        await internal('update public.user_roles set object_ids=$2::uuid[] where user_id=$1',[actor,[object,offObject]])
      }
      // Реальная запись и сохранённый done, потерянный ACK моделируется ровно
      // на границе завершившегося COMMIT, а не подменой ответа core.
      const fifth=source(84,{projectId:project});sources.set(fifth.vorId,fifth)
      const realWrite=db.write;let lost=false
      db.write=async (who,fn,opts)=>{
        const result=await realWrite(who,fn,opts)
        if(opts?.reportCommitUncertain&&!lost){lost=true;throw Object.assign(new Error('Синтетическая потеря ACK'),{code:'OSP_DB_COMMIT_UNCERTAIN'})}
        return result
      }
      try {
        const saved=await app.inject({method:'POST',url:postUrl,headers:h(id(1012)),payload:bodyFor(fifth)})
        assert.equal(lost,true);assert.equal(saved.statusCode,201,saved.body)
        const replay=await app.inject({method:'POST',url:postUrl,headers:h(id(1012)),payload:bodyFor(fifth)})
        assert.equal(replay.statusCode,201,replay.body);assert.deepEqual(replay.json(),saved.json())
        assert.equal(calls.filter(c=>c.path.includes(fifth.vorId+'/content')).length,1)
      } finally {db.write=realWrite}
      // Малые синтетические deadlines через настоящую HTTP-цепочку. Ключ
      // занят row-lock, а pool другой команды исчерпан — срок отвечает РАНЬШЕ
      // отпускания замков; после отпускания никаких поздних claims/записей.
      const shortApp=Fastify({logger:false}),shortLimits={...Object.fromEntries(['authFail','estimatInboundRead','estimatInboundWrite','estimatRefresh'].map(n=>[n,createRateLimit({max:100,windowMs:60_000})]))}
      installAccess(shortApp,{authenticate:async()=>assert.fail('межсистемный ключ не сессия'),limiters:shortLimits,openRoutes:OPEN_ROUTES,userStatus:{get:async()=>null}})
      registerEstimatIntegration(shortApp,{estimat:runtime,identity,issuer,publicOrigin:ORIGIN,apiKeys,limiters:shortLimits,isReadOnly:()=>false,newPortal:true,requestWriteMs:300})
      await shortApp.ready()
      const locked=deferred(),unlockKey=deferred(),idempotency=id(1001)
      const lockKeyTx=db.write(null,async tx=>{await tx.query('select id from osp_private.api_keys where id=$1 for update',[keyId]);locked.resolve();await unlockKey.promise})
      try {
        await locked.promise;const begin=performance.now()
        const timeout=await shortApp.inject({method:'POST',url:postUrl,headers:h(idempotency,COR),payload:bodyFor(third)})
        assert.equal(timeout.statusCode,502,timeout.body);assert.equal(timeout.json().error,'estimat_unavailable')
        assert.ok(performance.now()-begin<1200,'не ждём штатный lock_timeout')
      } finally {unlockKey.resolve();await lockKeyTx;await shortApp.close()}
      assert.equal((await one('select count(*)::int n from osp_private.integration_requests where idempotency_key=$1',[idempotency])).n,0)
      const oneDb=await fixture.serverDb({max:1}),oneKeys=createApiKeyStore({db:oneDb,isReadOnly:()=>false}),poolApp=Fastify({logger:false})
      const poolLimits={...Object.fromEntries(['authFail','estimatInboundRead','estimatInboundWrite','estimatRefresh'].map(n=>[n,createRateLimit({max:100,windowMs:60_000})]))}
      installAccess(poolApp,{authenticate:async()=>assert.fail(),limiters:poolLimits,openRoutes:OPEN_ROUTES,userStatus:{get:async()=>null}})
      registerEstimatIntegration(poolApp,{estimat:runtime,identity,issuer,publicOrigin:ORIGIN,apiKeys:oneKeys,limiters:poolLimits,isReadOnly:()=>false,newPortal:true,requestReadMs:150})
      await poolApp.ready()
      const heldPool=deferred(),freePool=deferred(),poolOwner=oneDb.read(null,async()=>{heldPool.resolve();await freePool.promise})
      try {
        await heldPool.promise;const begin=performance.now()
        const timeout=await poolApp.inject({method:'GET',url:listUrl(project),headers:h()})
        assert.equal(timeout.statusCode,503,timeout.body);assert.equal(timeout.json().error,'integration_disabled')
        assert.ok(performance.now()-begin<1000,'не ждём штатный pool timeout')
      } finally {freePool.resolve();await poolOwner;await poolApp.close();await oneKeys.idle()}
      assert.equal((await oneDb.read(null,tx=>tx.query('select 1 as ok'))).rows[0].ok,1)
      const unlink=await app.inject({method:'POST',url:'/api/estimat/links/'+b.linkId+'/unlink',headers:{authorization:'Bearer staff-test'},payload:{expectedTargetVersion:b.targetVersion}})
      assert.equal(unlink.statusCode,200,unlink.body);assert.equal(unlink.json().endReason,'unlinked')
      // Откат миграции между проверками: сохраняется первый SQLSTATE,
      // выполняется ROLLBACK, а не новый mark в aborted transaction.
      fixture.sql('alter table osp_auth.identity_links rename to identity_links_missing')
      try {await assert.rejects(identity.userBySubject(issuer,subject),{code:'42P01'})}
      finally {fixture.sql('alter table osp_auth.identity_links_missing rename to identity_links')}
    }finally{await runtime.stop();await app.close();await apiKeys.idle();await new Promise(resolve=>fake.close(resolve))}
  })
})
