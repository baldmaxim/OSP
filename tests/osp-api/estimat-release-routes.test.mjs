// Э7c: реальный страж Fastify, строгий вход и безопасные отказы. SQL и выпуск
// на временном PG проверены отдельным сценарием в estimat-release-store.test.mjs.
import {describe,it} from 'node:test'
import assert from 'node:assert/strict'
import Fastify from '../../server/osp-api/node_modules/fastify/fastify.js'
import {installAccess} from '../../server/osp-api/src/lib/access.js'
import {createRateLimit} from '../../server/osp-api/src/lib/limits.js'
import {registerEstimatRelease} from '../../server/osp-api/src/routes/estimatRelease.js'
import {EstimatReleaseError} from '../../server/osp-api/src/lib/estimatReleaseStore.js'
import {buildApp,defaultDeps} from '../../server/osp-api/src/app.js'
import {loadConfig} from '../../server/osp-api/src/config.js'
import {ESTIMAT_SCHEMA_QUERY} from '../../server/osp-api/src/lib/estimatCapability.js'

const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const U=id(1),L=id(2),R=id(3),K=id(4),B=id(5),T=id(6),O=id(7),S=id(8)
const TOKEN='sha256:'+'a'.repeat(64),NEW='sha256:'+'b'.repeat(64),at='2026-12-11T10:00:00Z'
const ACK='/api/estimat/links/'+L+'/acknowledge',FORM='/api/estimat/links/'+L+'/releases',DOWNLOAD='/api/estimat/releases/'+R+'/download',NOTIFY='/api/estimat/notifications'
const staff={role:'view',is_approved:true,is_blocked:false,counterparty_id:null}
const refuse=(code,details)=>new EstimatReleaseError(code,details)
const body={expectedContentToken:TOKEN}
const formed={releaseId:R,linkId:L,targetVorId:S,targetVersion:'2',seq:1,contentToken:TOKEN,generatorVersion:'estimat-book-1',fileSize:15,createdAt:at,
  publishedAt:null,publishedBy:null,s3DocumentId:null,empty:false,publicationError:null}
async function harness(t,{limit=30,old=false,operationMs}={}) {
  const state={active:true,schema:true,notifySchema:true,storage:true,book:true,readonly:false,calls:[],refresh:0,releaseMissing:0,notifyMissing:0,seen:new Map()}
  const life=new AbortController()
  const cap={active:()=>state.active,bookAvailable:()=>state.active&&state.book,releaseSchemaReady:()=>state.schema,notificationsSchemaReady:()=>state.notifySchema,
    refresh:async opts=>{assert.equal(opts.external,false);assert.ok(opts.dbOptions.signal instanceof AbortSignal);assert.ok(Number.isFinite(opts.dbOptions.deadlineAt));state.refresh++},releaseSchemaFailed:()=>{state.releaseMissing++;state.schema=false},notificationsSchemaFailed:()=>{state.notifyMissing++;state.notifySchema=false}}
  const release={
    async acknowledge(who,link,opt){state.calls.push(['ack',who,link,opt]);if(state.error)throw state.error;if(state.wait)await state.wait(opt.signal);return{linkId:link,acknowledgedToken:opt.expectedContentToken,acknowledgedAt:at}},
    async formRelease(who,link,opt){if(state.error)throw state.error
      const fingerprint=JSON.stringify([link,opt.expectedContentToken,opt.batchId]),prior=state.seen.get(opt.idempotencyKey)
      if(prior&&prior!==fingerprint)throw refuse('idempotency_conflict')
      if(!prior){opt.assertCreate();state.seen.set(opt.idempotencyKey,fingerprint)}
      state.calls.push(['form',who,link,opt]);return{httpStatus:201,body:formed}},
    async downloadRelease(who,releaseId,opt){state.calls.push(['download',who,releaseId,opt]);if(state.error)throw state.error;return{presigned_url:'https://fixture.invalid/signed',expires_in:300,file_name:'ВОР — выпуск 1.xlsx'}},
  }
  const db=old?null:{read:async(who,fn,opts)=>{assert.ok(opts.signal instanceof AbortSignal);assert.ok(Number.isFinite(opts.deadlineAt));return fn({query:async(sql,args)=>{state.calls.push(['notify',who,sql,args]);if(state.error)throw state.error;await state.afterNotify?.()
    return{rows:[{r:{items:[{linkId:L,slotId:S,tenderId:T,objectId:O,tenderNumber:null,objectName:'Объект',slotName:'Слот',contentToken:NEW,checkedAt:at,
      priceToken:TOKEN,unitPrice:111,releaseIds:[R],payload:'закрыто'}],nextCursor:L,hidden:'закрыто'}}]} }})}}
  const app=Fastify({logger:false}),limiters={estimatRelease:createRateLimit({max:limit,windowMs:60_000})}
  installAccess(app,{authenticate:async(req,reply)=>{
    const key=req.headers.authorization
    if(!['Bearer staff','Bearer contractor','Bearer blocked'].includes(key)){reply.code(401).send({error:'Войдите'});return null}
    return{user:{id:key==='Bearer staff'?U:key==='Bearer contractor'?id(10):id(11)},who:{userId:U,email:'staff@example.invalid'}}
  },userStatus:{get:async user=>user===U?staff:user===id(10)?{...staff,role:'contractor',counterparty_id:id(12)}:{...staff,is_blocked:true}},limiters,openRoutes:[]})
  registerEstimatRelease(app,{estimat:{capability:cap,release:old?null:release,abortSignal:life.signal,config:{liveIntervalSec:300},releaseStorageReady:()=>state.storage},
    db,isReadOnly:()=>state.readonly,now:()=>Date.parse(at),operationMs})
  await app.ready();t.after(async()=>{life.abort();await app.close()})
  const request=(method,url,payload,over={})=>app.inject({method,url,headers:Object.fromEntries(Object.entries({authorization:'Bearer staff','idempotency-key':K,...over}).filter(([,v])=>v!==undefined)),...(payload===undefined?{}:{payload})})
  return{app,request,state,life}
}
describe('Э7c: защищённые маршруты выпуска и уведомлений',()=>{
  it('только сотрудник; межсистемный ключ не даёт прав, HEAD не зарегистрирован, вход строгий',async t=>{
    const f=await harness(t)
    for(const [method,url,payload] of [['POST',ACK,body],['POST',FORM,body],['GET',DOWNLOAD],['GET',NOTIFY]]){
      for(const [auth,status] of [[undefined,401],['Bearer contractor',403],['Bearer blocked',403],['Bearer osp_est_'+ 'a'.repeat(43),401]])
        assert.equal((await f.request(method,url,payload,{authorization:auth})).statusCode,status)
    }
    for(const [url,payload,headers] of [[ACK,{...body,priceToken:TOKEN},{}],[ACK,{expectedContentToken:'bad'},{}],[FORM,{...body,batchId:null},{}],[FORM,body,{'idempotency-key':'bad'}]])
      assert.equal((await f.request('POST',url,payload,headers)).statusCode,400)
    for(const url of [DOWNLOAD+'?key=other',NOTIFY+'?cursor=bad',NOTIFY+'?limit=999',DOWNLOAD.replace(R,'bad')])
      assert.equal((await f.request('GET',url)).statusCode,400)
    assert.equal(f.app.hasRoute({method:'HEAD',url:'/api/estimat/releases/:id/download'}),false)
    assert.equal(f.app.hasRoute({method:'HEAD',url:NOTIFY}),false)
    assert.equal(f.state.calls.length,0)
  })
  it('точный ответ ядра, who из входа, TTL скачивания; уведомления проецируются без цен и истории',async t=>{
    const f=await harness(t)
    assert.deepEqual((await f.request('POST',ACK,body)).json(),{linkId:L,acknowledgedToken:TOKEN,acknowledgedAt:at})
    const result=await f.request('POST',FORM,{...body,batchId:B});assert.equal(result.statusCode,201);assert.deepEqual(result.json(),formed)
    const replay=await f.request('POST',FORM,{...body,batchId:B});assert.equal(replay.statusCode,201);assert.deepEqual(replay.json(),formed)
    const down=await f.request('GET',DOWNLOAD);assert.deepEqual(down.json(),{presigned_url:'https://fixture.invalid/signed',expires_in:300,file_name:'ВОР — выпуск 1.xlsx'})
    const n=await f.request('GET',NOTIFY+'?cursor='+L);assert.equal(n.statusCode,200,n.body)
    assert.equal(n.headers['cache-control'],'private, no-store');assert.equal(down.headers['cache-control'],'private, no-store')
    assert.deepEqual(n.json(),{items:[{linkId:L,slotId:S,tenderId:T,objectId:O,tenderNumber:null,objectName:'Объект',slotName:'Слот',contentToken:NEW,checkedAt:at}],nextCursor:L})
    assert.deepEqual(f.state.calls.map(c=>c[0]),['ack','form','form','download','notify'])
    for(const c of f.state.calls)assert.equal(c[1].userId,U)
    assert.equal(f.state.calls[1][3].idempotencyKey,K);assert.equal(f.state.calls[1][3].batchId,B)
    assert.deepEqual(f.state.calls.at(-1)[3],[L,300,new Date(at)])
  })
  it('барьеры, отсутствие S3, старая схема и выключенный live: ACK без S3, скачивание истории без ключа',async t=>{
    const f=await harness(t)
    f.state.storage=false
    assert.equal((await f.request('POST',ACK,body)).statusCode,200)
    assert.equal((await f.request('POST',FORM,body)).json().code,'storage_unavailable')
    assert.equal((await f.request('GET',DOWNLOAD)).json().code,'storage_unavailable')
    f.state.storage=true;f.state.active=false
    assert.equal((await f.request('GET',DOWNLOAD)).statusCode,200)
    assert.equal((await f.request('POST',ACK,body)).statusCode,503)
    assert.equal((await f.request('GET',NOTIFY)).statusCode,503)
    f.state.active=true;f.state.readonly=true
    assert.equal((await f.request('POST',FORM,body)).statusCode,503)
    assert.equal((await f.request('GET',DOWNLOAD)).statusCode,200)
    assert.equal((await f.request('GET',NOTIFY)).statusCode,503)
    f.state.readonly=false;f.state.schema=false
    assert.equal((await f.request('GET',DOWNLOAD)).statusCode,503)
    assert.equal((await f.request('GET',NOTIFY)).statusCode,200,'SQL26 не зависит от SQL24')
    assert.deepEqual(f.state.calls.map(c=>c[0]),['ack','download','download','notify'])
    const old=await harness(t,{old:true})
    for(const [m,u,b] of [['POST',ACK,body],['POST',FORM,body],['GET',DOWNLOAD],['GET',NOTIFY]])assert.equal((await old.request(m,u,b)).statusCode,503)
    assert.equal(old.state.calls.length,0);assert.equal(old.state.refresh,0)
  })
  it('готовый replay не требует live, S3 или записи; конфликт отпечатка не маскируется барьером',async t=>{
    const f=await harness(t),first=await f.request('POST',FORM,body)
    assert.equal(first.statusCode,201)
    f.state.active=false;f.state.storage=false;f.state.readonly=true
    const r=await f.request('POST',FORM,body);assert.equal(r.statusCode,201,r.body);assert.equal(r.body,first.body)
    const conflict=await f.request('POST',FORM,{expectedContentToken:NEW});assert.equal(conflict.statusCode,409);assert.equal(conflict.json().code,'idempotency_conflict')
    assert.equal((await f.request('POST',FORM,body,{'idempotency-key':B})).statusCode,503)
    assert.equal(f.state.seen.size,1)
    assert.equal((await f.request('GET',NOTIFY)).statusCode,503)
  })
  it('уведомления не возвращаются, если барьер включился во время чтения SQL',async t=>{
    const f=await harness(t);f.state.afterNotify=()=>{f.state.readonly=true}
    const r=await f.request('GET',NOTIFY);assert.equal(r.statusCode,503);assert.equal(r.json().items,undefined)
    assert.equal(f.state.calls.filter(c=>c[0]==='notify').length,1)
    assert.equal((await f.request('GET',DOWNLOAD)).statusCode,200)
  })
  it('безопасные детали, Retry-After, пропажа схемы, таймер и лимит',async t=>{
    const f=await harness(t,{limit:5})
    f.state.error=refuse('source_changed',{currentContentToken:NEW,secret:'закрыто',priceToken:TOKEN})
    const changed=await f.request('POST',ACK,body);assert.equal(changed.statusCode,409);assert.deepEqual(changed.json().details,{currentContentToken:NEW})
    f.state.error=refuse('idempotency_in_progress',{s3Key:'закрыто'});const busy=await f.request('POST',FORM,body)
    assert.equal(busy.statusCode,409);assert.equal(busy.headers['retry-after'],'5');assert.equal(busy.json().details,undefined)
    f.state.error=Object.assign(refuse('integration_disabled'),{noSchema:true});assert.equal((await f.request('POST',ACK,body)).statusCode,503)
    assert.equal(f.state.releaseMissing,1);f.state.schema=true
    f.state.error=Object.assign(new Error('закрыто'),{code:'EM403'});assert.equal((await f.request('GET',NOTIFY)).statusCode,403)
    f.state.error=Object.assign(new Error('закрыто'),{code:'42883'});assert.equal((await f.request('GET',NOTIFY)).statusCode,503);assert.equal(f.state.notifyMissing,1)
    f.state.error=null
    for(let i=0;i<2;i++)assert.equal((await f.request('POST',ACK,body)).statusCode,200)
    assert.equal((await f.request('POST',ACK,body)).statusCode,429)
    // Короткий срок — только у запросов, чей исход от скорости машины не зависит (503 и 429): обычный запрос под
    // нагрузкой в 15 мс не укладывается и получает 503 вместо своего ответа.
    const g=await harness(t,{limit:1,operationMs:15})
    // Таймер срока маршрута снят с учёта цикла событий (unref): ждущий обработчик сам держит цикл живым, иначе процесс теста завершается
    // раньше срока и отменяет остальные тесты файла («Promise resolution is still pending…»).
    g.state.wait=signal=>new Promise((_,reject)=>{
      const keep=setInterval(()=>{},50)
      signal.addEventListener('abort',()=>{clearInterval(keep);reject(refuse('integration_disabled'))},{once:true})
    })
    assert.equal((await g.request('POST',ACK,body)).statusCode,503)
    assert.equal((await g.request('POST',ACK,body)).statusCode,429,'не уложившийся в срок запрос тоже расходует лимит')
  })
  it('нет операции книги EstiMat: новая работа — book_not_in_api, повтор по ключу и ACK проходят',async t=>{
    const f=await harness(t),first=await f.request('POST',FORM,body)
    assert.equal(first.statusCode,201)
    f.state.book=false
    const replay=await f.request('POST',FORM,body)
    assert.equal(replay.statusCode,201,replay.body);assert.equal(replay.body,first.body)
    assert.equal((await f.request('POST',ACK,body)).statusCode,200,'ACK не требует книги')
    const fresh=await f.request('POST',FORM,body,{'idempotency-key':B})
    assert.equal(fresh.statusCode,503,fresh.body)
    assert.deepEqual(fresh.json(),{code:'book_not_in_api',error:'EstiMat пока не отдаёт книгу ВОР — выпуск недоступен'})
    assert.equal(fresh.headers['retry-after'],undefined,'без повтора: операции нет, ждать нечего')
    assert.equal(f.state.seen.size,1,'новая работа не начата')
    // Операция появилась в спецификации — та же новая работа проходит.
    f.state.book=true
    assert.equal((await f.request('POST',FORM,body,{'idempotency-key':B})).statusCode,201)
    // Выключенный live важнее: «выпуск выключен», а не «нет книги».
    f.state.book=false;f.state.active=false
    assert.equal((await f.request('POST',FORM,body,{'idempotency-key':id(20)})).json().code,'integration_disabled')
  })
  it('422 с номером строки и причиной, 503 с Retry-After и срок EstiMat доходят до ответа; лишние поля не проходят',async t=>{
    const f=await harness(t),post=()=>f.request('POST',FORM,body)
    f.state.error=refuse('unsupported_content',{kpRow:17,reason:'total_word',name:'Итого по разделу',value:'закрыто'})
    let r=await post()
    assert.equal(r.statusCode,422,r.body);assert.deepEqual(r.json(),{code:'unsupported_content',error:'Состав нельзя сохранить без искажения',details:{kpRow:17,reason:'total_word'}})
    assert.equal(r.headers['retry-after'],undefined)
    for(const reason of ['digits_only','header_word']){
      f.state.error=refuse('unsupported_content',{kpRow:3,reason});assert.deepEqual((await post()).json().details,{kpRow:3,reason})
    }
    // Недопустимые значения: детали отбрасываются целиком, код и текст остаются.
    for(const bad of [{kpRow:0,reason:'total_word'},{kpRow:1.5,reason:'total_word'},{kpRow:'7',reason:'total_word'},{kpRow:5,reason:'Итого'},{kpRow:5},{reason:'digits_only'},null]){
      f.state.error=refuse('unsupported_content',bad);r=await post()
      assert.equal(r.statusCode,422);assert.equal(r.json().code,'unsupported_content');assert.equal(r.json().details,undefined)
    }
    f.state.error=refuse('estimat_unavailable',{retryAfter:30,body:'закрыто'});r=await post()
    assert.equal(r.statusCode,503);assert.equal(r.headers['retry-after'],'30');assert.deepEqual(r.json().details,{retryAfter:30})
    // Срок вне 1…120 с не проходит; без срока — Retry-After: 5 и без details.
    for(const bad of [{retryAfter:0},{retryAfter:121},{retryAfter:'5'},{retryAfter:2.5},undefined]){
      f.state.error=refuse('estimat_unavailable',bad);r=await post()
      assert.equal(r.statusCode,503);assert.equal(r.headers['retry-after'],'5');assert.equal(r.json().details,undefined)
    }
    for(const sec of [1,120]){f.state.error=refuse('estimat_unavailable',{retryAfter:sec});assert.equal((await post()).headers['retry-after'],String(sec))}
    // Чужая ошибка: безопасный отказ без деталей, заголовок по умолчанию.
    f.state.error=Object.assign(new Error('секрет'),{details:{retryAfter:30}});r=await post()
    assert.equal(r.statusCode,503);assert.equal(r.json().code,'estimat_unavailable');assert.equal(r.headers['retry-after'],'5');assert.equal(r.json().details,undefined)
    assert.doesNotMatch(r.body,/секрет/)
  })
  it('книга слишком тяжела — 422 без повтора; verification_failed — 503 без деталей; «занято» и «не хватило времени» — Retry-After 5, детали других кодов отброшены',async t=>{
    const f=await harness(t),post=()=>f.request('POST',FORM,body)
    f.state.error=refuse('book_too_heavy',{kind:'memory',kpRow:9});let r=await post()
    assert.equal(r.statusCode,422,r.body)
    assert.deepEqual(r.json(),{code:'book_too_heavy',error:'Книга EstiMat слишком тяжела для кабинета подрядчика — разделите ВОР в EstiMat'})
    assert.equal(r.headers['retry-after'],undefined)
    f.state.error=refuse('verification_failed',{kind:'vor_id',kpRow:4});r=await post()
    assert.equal(r.statusCode,503);assert.equal(r.json().code,'verification_failed');assert.equal(r.json().details,undefined)
    assert.equal(r.json().error,'Не удалось проверить книгу EstiMat — повторите позже')
    for(const code of ['release_busy','idempotency_in_progress']){
      f.state.error=refuse(code,{retryAfter:99,kpRow:1});r=await post()
      assert.equal(r.headers['retry-after'],'5');assert.equal(r.json().details,undefined)
    }
    // Не хватило времени: явная проверка остатка срока ядра; Retry-After 5, без details, отдельно от «интеграция отключена».
    f.state.error=refuse('release_deadline',{kpRow:1,retryAfter:99});r=await post()
    assert.equal(r.statusCode,503);assert.equal(r.headers['retry-after'],'5')
    assert.deepEqual(r.json(),{code:'release_deadline',error:'Не хватило времени сформировать выпуск — повторите позже'})
    f.state.error=refuse('integration_disabled');r=await post()
    assert.equal(r.json().code,'integration_disabled');assert.equal(r.headers['retry-after'],undefined)
    f.state.error=refuse('release_busy');r=await post()
    assert.equal(r.statusCode,503);assert.deepEqual(r.json(),{code:'release_busy',error:'Формируется другой выпуск — повторите позже'})
    f.state.error=refuse('source_changed',{currentContentToken:NEW,kpRow:1});assert.deepEqual((await post()).json().details,{currentContentToken:NEW})
    f.state.error=refuse('source_changed',{currentContentToken:'плохой'});assert.equal((await post()).json().details,undefined)
  })
  it('buildApp создаёт ядро без S3 и не вызывает S3 на старом портале/без live',async()=>{
    const fault=()=>{throw Object.assign(new Error('нет таблиц'),{code:'42P01'})}
    const db={read:async(_who,fn)=>fn({query:async sql=>sql===ESTIMAT_SCHEMA_QUERY?{rows:[{ready:true,liveReady:true,releaseReady:true,notificationsReady:true}]}:fault()}),write:async()=>fault(),close:async()=>{},recovery:()=>null,stats:()=>({})}
    const cfg=loadConfig({OSP_DB_URL:'postgres://fake:fake@localhost/fake',OSP_PGRST_URL:'http://127.0.0.1:9',OSP_PGRST_JWT_SECRET:'gateway-secret-0123456789-abcdefghij',OSP_PGRST_DB_ROLE:'api_login'})
    cfg.estimat.timers=false
    const app=buildApp({config:cfg,logger:false,deps:{...defaultDeps,createDb:()=>db,createS3:()=>assert.fail('не настроен S3')}})
    try{await app.ready();await app.estimat.capability.refresh({external:false});assert.ok(app.estimat.release);assert.equal(app.estimat.releaseStorageReady(),false);assert.equal(app.estimat.capability.releaseSchemaReady(),true)}finally{await app.close()}
  })
})
