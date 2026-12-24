// Э8b: реальный Fastify/access, формы и безопасная проекция HTTP. Подменены
// только границы private SQL/S3; фактические права отдельно на PG.
import {describe,it} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import Fastify from '../../server/osp-api/node_modules/fastify/fastify.js'
import {installAccess} from '../../server/osp-api/src/lib/access.js'
import {createRateLimit} from '../../server/osp-api/src/lib/limits.js'
import {registerEstimatPublication} from '../../server/osp-api/src/routes/estimatPublication.js'
import {EstimatPublicationError} from '../../server/osp-api/src/lib/estimatPublicationStore.js'
import {buildApp,defaultDeps} from '../../server/osp-api/src/app.js'
import {loadConfig} from '../../server/osp-api/src/config.js'
import {ESTIMAT_SCHEMA_QUERY} from '../../server/osp-api/src/lib/estimatCapability.js'
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const U=id(1),T=id(2),R=id(3),P=id(4),D=id(5),S=id(6),V=id(7)
const PUBLISH='/api/estimat/releases/'+R+'/publish',LOAD='/api/estimat/releases/'+R+'/load-estimate',MAPPING='/api/estimat/tenders/'+T+'/supply-mapping'
const pubBody={expectedTargetVersion:'12'},loadBody={...pubBody,expectedEstimateVersion:null}
const pubResult={publicationId:P,releaseId:R,targetVorId:S,targetVersion:'13',s3DocumentId:D,publishedAt:'2026-12-11T10:00:00Z',already:false}
const loadResult={releaseId:R,targetVorId:S,targetVersion:'13',estimateName:'Тест',version:{version_id:V,seq:1,rows:0,previous_version_id:null,previous_seq:null,previous_kept:false,kp_counterparties:0},already:false}
const staff={role:'view',is_approved:true,is_blocked:false,counterparty_id:null}
const refuse=(code,details)=>new EstimatPublicationError(code,details)
async function harness(t,{old=false,noDb=old,limit=30,operationMs}={}){
  const state={schema:true,mapping:true,known:true,reason:null,readonly:false,storage:true,calls:[],refresh:0,pubFailed:0,mapFailed:0}
  const ctl=new AbortController(),config={live:true}
  const capability={publicationSchemaReady:()=>state.schema,mappingSchemaReady:()=>state.mapping,mappingSchemaKnown:()=>state.known,schemaReason:()=>state.reason,
    active:()=>false, // готовая книга не требует действующего ключа внешнего API
    refresh:async opts=>{assert.equal(opts.external,false);assert.ok(opts.dbOptions.signal instanceof AbortSignal);assert.ok(Number.isFinite(opts.dbOptions.deadlineAt));state.refresh++},
    publicationSchemaFailed:()=>{state.pubFailed++;state.schema=false},mappingSchemaFailed:()=>{state.mapFailed++;if(state.helperGone)state.mapping=false}}
  const publication={
    async publish(who,release,opt){state.calls.push(['publish',who,release,opt]);if(state.error)throw state.error;if(state.wait)await state.wait(opt.signal);return pubResult},
    async loadEstimate(who,release,opt){state.calls.push(['load',who,release,opt]);if(state.error)throw state.error;return loadResult},
  }
  const db=noDb?null:{read:async(who,fn,opts)=>{assert.ok(opts.signal instanceof AbortSignal);assert.ok(Number.isFinite(opts.deadlineAt));return fn({query:async(sql,args)=>{
    if(sql.includes('to_regprocedure')){
      assert.equal(who,null);assert.match(sql,/estimat_supply_mapping\(uuid\)/)
      state.calls.push(['probe',sql]);if(state.probeError)throw state.probeError
      return{rows:state.probeRows??[{exists:true}]}
    }
    assert.equal(who.userId,U);state.calls.push(['mapping',who,sql,args]);if(state.error)throw state.error
    return{rows:[{r:state.rawMapping??{mappings:[{documentId:D,estimateName:'Тест',boundSourceId:V,priceToken:'закрыто',s3Key:'закрыто'}],private:'скрыто'}}]}
  }})}}
  const app=Fastify({logger:false}),limiters={estimatRelease:createRateLimit({max:limit,windowMs:60_000})}
  installAccess(app,{authenticate:async(req,reply)=>{
    const key=req.headers.authorization
    if(!['Bearer staff','Bearer contractor','Bearer blocked'].includes(key)){reply.code(401).send({error:'Войдите'});return null}
    return{user:{id:key==='Bearer staff'?U:key==='Bearer contractor'?id(10):id(11)},who:{userId:U,email:'staff@example.invalid'}}
  },userStatus:{get:async user=>user===U?staff:user===id(10)?{...staff,role:'contractor',counterparty_id:id(12)}:{...staff,is_blocked:true}},limiters,openRoutes:[]})
  registerEstimatPublication(app,{estimat:{capability,publication:noDb?null:publication,abortSignal:ctl.signal,config,publicationStorageReady:()=>state.storage},db,isReadOnly:()=>state.readonly,legacyPortal:old,operationMs})
  await app.ready();t.after(async()=>{ctl.abort();await app.close()})
  const request=(method,url,payload,over={})=>app.inject({method,url,headers:Object.fromEntries(Object.entries({authorization:'Bearer staff',...over}).filter(([,v])=>v!==undefined)),...(payload===undefined?{}:{payload})})
  return{app,state,config,request}
}
describe('Э8b: защищённое действие и сопоставление для снабжения',()=>{
  it('только сотрудник, никакого ключа интеграции/HEAD, строгие тела, обязательный expectedEstimateVersion',async t=>{
    const f=await harness(t)
    for(const [m,u,b] of [['POST',PUBLISH,pubBody],['POST',LOAD,loadBody],['GET',MAPPING]])
      for(const [auth,status] of [[undefined,401],['Bearer contractor',403],['Bearer blocked',403],['Bearer osp_est_'+ 'z'.repeat(43),401]])
        assert.equal((await f.request(m,u,b,{authorization:auth})).statusCode,status)
    for(const [u,b] of [[PUBLISH,{...pubBody,price:1}],[PUBLISH,{expectedTargetVersion:0}],[PUBLISH,{expectedTargetVersion:'0'}],
      [LOAD,pubBody],[LOAD,{...loadBody,expectedEstimateVersion:'bad'}],[LOAD,{...loadBody,estimateName:''}],[LOAD,{...loadBody,rows:[]}],
      [LOAD,{...loadBody,estimateName:'x'.repeat(501)}]])assert.equal((await f.request('POST',u,b)).statusCode,400)
    assert.equal((await f.request('GET',MAPPING+'?source=bad')).statusCode,400)
    assert.equal(f.app.hasRoute({method:'HEAD',url:'/api/estimat/tenders/:id/supply-mapping'}),false)
    assert.equal(f.state.calls.length,0)
  })
  it('точные ответы ядра, реальный who, срок и параметры CAS; загрузка не зависит от S3/ключа',async t=>{
    const f=await harness(t)
    const p=await f.request('POST',PUBLISH,pubBody);assert.equal(p.statusCode,200,p.body);assert.deepEqual(p.json(),pubResult)
    f.state.storage=false
    const w=await f.request('POST',LOAD,{...loadBody,expectedEstimateVersion:V,estimateName:' Тест '});assert.equal(w.statusCode,200,w.body);assert.deepEqual(w.json(),loadResult)
    assert.equal((await f.request('POST',PUBLISH,pubBody)).json().code,'storage_unavailable')
    for(const c of f.state.calls){assert.equal(c[1].userId,U);assert.ok(c[3].signal instanceof AbortSignal);assert.ok(Number.isFinite(c[3].deadlineAt))}
    assert.deepEqual(f.state.calls.map(c=>c[0]),['publish','load']);assert.equal(f.state.calls[1][3].expectedEstimateVersion,V);assert.equal(f.state.calls[1][3].estimateName,'Тест')
  })
  it('off/read-only блокируют запись, но не сопоставление обычного файла; только настоящая старая схема возвращает код fallback',async t=>{
    const f=await harness(t);f.config.live=false;f.state.readonly=true;f.state.schema=false;f.state.storage=false
    for(const [u,b] of [[PUBLISH,pubBody],[LOAD,loadBody]])assert.equal((await f.request('POST',u,b)).statusCode,503)
    const map=await f.request('GET',MAPPING);assert.equal(map.statusCode,200,map.body);assert.deepEqual(map.json(),{mappings:[{documentId:D,estimateName:'Тест',boundSourceId:V}]})
    assert.equal(map.headers['cache-control'],'private, no-store')
    // Общая readiness могла остаться false после чужого schemaEpoch.
    // Реальный helper всё равно вызывается прямо, без refresh/probe.
    const refreshes=f.state.refresh;f.state.mapping=false;f.state.known=false;f.state.reason='db_error'
    const actual=await f.request('GET',MAPPING);assert.equal(actual.statusCode,200,actual.body);assert.deepEqual(actual.json(),map.json())
    assert.equal(f.state.refresh,refreshes);assert.equal(f.state.calls.filter(c=>c[0]==='probe').length,0)
    const old=await harness(t,{old:true});assert.equal((await old.request('POST',PUBLISH,pubBody)).statusCode,503);assert.deepEqual((await old.request('GET',MAPPING)).json(),{error:'mapping_schema_missing'})
    assert.equal(old.state.calls.length,0);assert.equal(old.state.refresh,0)
    const brokenNew=await harness(t,{noDb:true});const unavailable=await brokenNew.request('GET',MAPPING)
    assert.equal(unavailable.statusCode,503);assert.notEqual(unavailable.json().error,'mapping_schema_missing')
    f.state.rawMapping={mappings:[{documentId:D,estimateName:'А',boundSourceId:null},{documentId:D,estimateName:'Б',boundSourceId:null}]}
    const ambiguous=await f.request('GET',MAPPING);assert.equal(ambiguous.statusCode,503);assert.notEqual(ambiguous.json().error,'mapping_schema_missing')
    f.state.rawMapping={mappings:[{documentId:D,estimateName:'А',boundSourceId:null}]}
    assert.deepEqual((await f.request('GET',MAPPING)).json(),f.state.rawMapping)
    f.state.rawMapping={mappings:[{documentId:D,estimateName:'А'}]}
    const incomplete=await f.request('GET',MAPPING);assert.equal(incomplete.statusCode,503);assert.notEqual(incomplete.json().error,'mapping_schema_missing')
  })
  it('ошибки прав/CAS/совместимости и потеря схемы без приватных деталей; DB ошибка не вызывает fallback',async t=>{
    const f=await harness(t)
    f.state.error=refuse('target_version_conflict',{currentTargetVersion:'13',secret:'закрыто'})
    const stale=await f.request('POST',PUBLISH,pubBody);assert.equal(stale.statusCode,409);assert.deepEqual(stale.json().details,{currentTargetVersion:'13'})
    f.state.error=refuse('publication_incompatible',{publicationError:'empty',priceToken:'закрыто'})
    const empty=await f.request('POST',PUBLISH,pubBody);assert.equal(empty.statusCode,409);assert.deepEqual(empty.json().details,{publicationError:'empty'})
    f.state.error=refuse('estimate_version_conflict',{arbitrary:'закрыто'});assert.equal((await f.request('POST',LOAD,loadBody)).json().details,undefined)
    f.state.error=Object.assign(refuse('integration_disabled'),{noSchema:true});assert.equal((await f.request('POST',LOAD,loadBody)).statusCode,503);assert.equal(f.state.pubFailed,1)
    for(const [code,status] of [['EM403',403],['EM404',404],['08006',503],['42P01',503]]){
      f.state.error=Object.assign(new Error('закрытый SQL'),{code});const r=await f.request('GET',MAPPING);assert.equal(r.statusCode,status,r.body);assert.notEqual(r.json().error,'mapping_schema_missing');assert.doesNotMatch(r.body,/закрытый SQL/)
    }
    f.state.error=Object.assign(new Error('mapping_conflict'),{code:'EM409',detail:'закрытые имена'})
    const conflict=await f.request('GET',MAPPING);assert.equal(conflict.statusCode,409);assert.equal(conflict.json().code,'mapping_conflict');assert.doesNotMatch(conflict.body,/закрытые имена/)
    f.state.error=Object.assign(new Error('нет функции'),{code:'42883'})
    for(const probeRows of [[{exists:true}],[],[{exists:'false'}],[{}]]){
      f.state.probeRows=probeRows;const unknown=await f.request('GET',MAPPING);assert.equal(unknown.statusCode,503);assert.notEqual(unknown.json().error,'mapping_schema_missing')
    }
    f.state.probeError=Object.assign(new Error('сбой каталога'),{code:'08006'})
    const badProbe=await f.request('GET',MAPPING);assert.equal(badProbe.statusCode,503);assert.notEqual(badProbe.json().error,'mapping_schema_missing')
    f.state.probeError=null;f.state.probeRows=[{exists:false}]
    const missing=await f.request('GET',MAPPING);assert.equal(missing.statusCode,503);assert.deepEqual(missing.json(),{error:'mapping_schema_missing'})
  })
  it('лимит команд отдельный от GET и передаётся отмена истёкшего запроса',async t=>{
    const g=await harness(t,{limit:1})
    assert.equal((await g.request('POST',PUBLISH,pubBody)).statusCode,200)
    assert.equal((await g.request('POST',LOAD,loadBody)).statusCode,429)
    assert.equal((await g.request('GET',MAPPING)).statusCode,200)
    // Короткий срок — только у запросов, чей исход от скорости машины не зависит (503 и 429): обычный запрос под
    // нагрузкой в 20 мс не укладывается и получает 503 вместо своего ответа.
    const f=await harness(t,{limit:1,operationMs:20})
    // Таймер срока маршрута снят с учёта цикла событий (unref): ждущий обработчик сам держит цикл живым, иначе процесс теста завершается
    // раньше срока и отменяет остальные тесты файла («Promise resolution is still pending…»).
    f.state.wait=signal=>new Promise((_,reject)=>{
      const keep=setInterval(()=>{},50)
      signal.addEventListener('abort',()=>{clearInterval(keep);reject(refuse('integration_disabled'))},{once:true})
    })
    assert.equal((await f.request('POST',PUBLISH,pubBody)).statusCode,503)
    assert.equal((await f.request('POST',LOAD,loadBody)).statusCode,429,'не уложившийся в срок запрос тоже расходует лимит')
  })
  it('buildApp с настоящим gatewayOn, но без direct DB не выдаёт legacy fallback',async()=>{
    const queries=[]
    const fake=createServer((req,res)=>{queries.push(req.url);res.setHeader('content-type','application/json');res.end(JSON.stringify([staff]))})
    await new Promise((resolve,reject)=>{fake.once('error',reject);fake.listen(0,'127.0.0.1',resolve)})
    const cfg=loadConfig({SUPABASE_URL:'https://fixture.invalid',SUPABASE_ANON_KEY:'synthetic-anon',
      OSP_PGRST_URL:'http://127.0.0.1:'+fake.address().port,OSP_PGRST_JWT_SECRET:'gateway-secret-0123456789-abcdefghij',OSP_PGRST_DB_ROLE:'api_login'})
    cfg.estimat.timers=false
    const app=buildApp({config:cfg,logger:false,deps:{...defaultDeps,createDb:()=>assert.fail('direct DB не настроена'),
      createSupabase:()=>({auth:{getUser:async()=>({data:{user:{id:U,email:'staff@example.invalid'}}})}})}})
    try{
      await app.ready();const r=await app.inject({method:'GET',url:MAPPING,headers:{authorization:'Bearer synthetic-staff'}})
      assert.equal(r.statusCode,503,r.body);assert.equal(r.json().code,'publication_unavailable');assert.notEqual(r.json().error,'mapping_schema_missing')
      assert.ok(queries.some(url=>url.includes('user_roles')),'реальная staff проверка через шлюз')
    }finally{await app.close();await new Promise(resolve=>fake.close(resolve))}
  })
  it('buildApp: ленивый S3, новая схема независимо от старых readiness',async()=>{
    const fault=()=>{throw Object.assign(new Error('нет таблиц'),{code:'42P01'})}
    const db={read:async(_who,fn)=>fn({query:async sql=>sql===ESTIMAT_SCHEMA_QUERY?{rows:[{ready:true,liveReady:true,releaseReady:true,publicationReady:true,mappingReady:true}]}:fault()}),write:async()=>fault(),close:async()=>{},recovery:()=>null,stats:()=>({})}
    const cfg=loadConfig({OSP_DB_URL:'postgres://fake:fake@localhost/fake',OSP_PGRST_URL:'http://127.0.0.1:9',OSP_PGRST_JWT_SECRET:'gateway-secret-0123456789-abcdefghij',OSP_PGRST_DB_ROLE:'api_login'})
    cfg.estimat.timers=false
    const app=buildApp({config:cfg,logger:false,deps:{...defaultDeps,createDb:()=>db,createS3:()=>assert.fail('не настроен S3')}})
    try{await app.ready();await app.estimat.capability.refresh({external:false});assert.ok(app.estimat.publication);assert.equal(app.estimat.publicationStorageReady(),false);assert.equal(app.estimat.capability.publicationSchemaReady(),true);assert.equal(app.estimat.capability.mappingSchemaReady(),true)}finally{await app.close()}
  })
})
