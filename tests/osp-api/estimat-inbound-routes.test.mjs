// У6: действительные HTTP-обработчики; детерминированные отказы из синтетических
// контролируемых границ, реальные JSON EstiMat. Успешные образцы — PG suite Э6а.
import { describe,it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Buffer } from 'node:buffer'
import Fastify from '../../server/osp-api/node_modules/fastify/fastify.js'
import { createRateLimit } from '../../server/osp-api/src/lib/limits.js'
import { installAccess } from '../../server/osp-api/src/lib/access.js'
import { createIdentity } from '../../server/osp-api/src/lib/auth/identity.js'
import { createEstimatRuntime } from '../../server/osp-api/src/lib/estimatRuntime.js'
import { ESTIMAT_LIVE_SCOPES,ESTIMAT_SCHEMA_QUERY } from '../../server/osp-api/src/lib/estimatCapability.js'
import { EstimatIntegrationError,createEstimatIntegrationStore } from '../../server/osp-api/src/lib/estimatIntegrationStore.js'
import { TENDER_LIST_REFUSALS,TENDER_VOR_LINK_REFUSALS } from '../../server/osp-api/src/lib/estimatVorContract.js'
import { registerEstimatIntegration,ESTIMAT_LIST_URL } from '../../server/osp-api/src/routes/estimatIntegration.js'
import { OPEN_ROUTES } from '../../server/osp-api/src/open-routes.js'
import { captureTenderSample } from './lib/estimat-tender-samples.mjs'

const sample=name=>JSON.parse(readFileSync(new URL(`../../integration/osp-tender/samples/content-${name}.json`,import.meta.url))).response
const regular=sample('200-regular'),dto=regular.body.data
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const T=id(1),K=id(2),SUB=id(3),USER=id(4),UNKNOWN=id(5),CONTRACTOR=id(6),BLOCKED=id(7),COR=id(8),IDEM=id(9),LINK=id(10),SLOT=id(11)
const issuer='https://issuer.example.invalid/realms/synthetic',origin='https://tender.example.invalid'
const key='osp_est_'+ 'a'.repeat(43),keyBad='synthetic-invalid',sha='a'.repeat(64),time=Date.parse('2026-12-11T10:00:00Z')
const POST=ESTIMAT_LIST_URL+'/'+T+'/vor-links',GET=ESTIMAT_LIST_URL+'?estimatProjectId='+dto.projectId+'&active=true'
const UNLINK='/api/estimat/links/'+LINK+'/unlink'
const body=(extra={})=>({estimatProjectId:dto.projectId,estimateId:dto.estimateId,sourceVorId:dto.vorId,sourceContentToken:dto.contentToken,
  targetVorId:null,expectedTargetVersion:null,replaceConfirmed:false,name:'Синтетическая ВОР',actorName:'Вымышленный сотрудник',...extra})
const headers=extra=>Object.fromEntries(Object.entries({authorization:'Bearer '+key,'x-actor-kc-sub':SUB,'x-correlation-id':COR,'idempotency-key':IDEM,...extra}).filter(([,v])=>v!==undefined))
const error=(code,details)=>new EstimatIntegrationError(code,details)
const response=(status,data,headers={})=>new Response(data===undefined?undefined:JSON.stringify(data),{status,headers})
const tick=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const noLeak=r=>assert.doesNotMatch(r.body,/unitPrice|priceToken|payloadSha256|synthetic-invalid|osp_est_|SECRET_/)

async function harness(t,{readLimit=120,writeLimit=30,failLimit=10,newPortal=true,requestWriteMs=18_000,requestReadMs=8_000}={}){
  let now=time
  const state={liveSchema:true,inboundSchema:true,readonly:false,configured:true,content:regular,requests:[],calls:[],journal:[],marks:[],claims:new Map(),keyLookups:0}
  const runtime=createEstimatRuntime({db:{read:async(_who,run)=>run({query:async(sql,args)=>{
    assert.equal(sql,ESTIMAT_SCHEMA_QUERY);assert.ok(args[4].includes('osp_private.estimat_inbound_list(uuid,text,timestamp with time zone,uuid,uuid)'))
    return{rows:[{ready:true,liveReady:state.liveSchema,inboundReady:state.inboundSchema}]}
  }})},config:{live:true,inbound:true,token:'estm_example.synthetic-inbound',baseUrl:'https://estimat.example.invalid'},
  deps:{now:()=>now,estimatClient:{sleep:async ms=>{now+=ms},fetch:async(url,opts)=>{
    const u=new URL(url);state.requests.push({path:u.pathname,query:u.search,headers:opts.headers})
    if(u.pathname.endsWith('/capabilities'))return response(200,{data:{role:'engineer',scopes:ESTIMAT_LIVE_SCOPES,projectId:null,expiresAt:null,apiVersion:'1.32.0',contractSha256:sha}})
    if(u.pathname.endsWith('/openapi.json'))return response(200,{info:{version:'1.32.0'},paths:{'/vors/{id}/content':{get:{}}}},{'x-contract-sha256':sha})
    assert.ok(u.pathname.endsWith('/content'))
    if(state.contentFetch)return state.contentFetch(url,opts)
    return response(state.content.status,state.content.body,state.content.headers)
  }}}})
  const identity=createIdentity({issuer,linkByEmail:true,db:{read:async(who,run)=>{
    assert.equal(who,null);let mark
    return run({mark:async value=>{mark=value;state.marks.push(value)},query:async(sql,args)=>{
      if(sql.includes('osp_auth.identity_links')){
        assert.equal(mark,'auth');assert.equal(args[0],issuer)
        if(args[1]===UNKNOWN)return{rows:[]}
        return{rows:[{user_id:args[1]===CONTRACTOR?CONTRACTOR:args[1]===BLOCKED?BLOCKED:state.actorUser??USER}]}
      }
      assert.equal(mark,'internal');assert.match(sql,/auth\.users/)
      const uid=args[0]
      return{rows:[{id:uid,email:'synthetic@example.invalid',role:uid===CONTRACTOR?'contractor':'engineer',
        counterparty_id:uid===CONTRACTOR?id(99):null,is_approved:uid!==BLOCKED,is_blocked:uid===BLOCKED}]}
    }})
  }}})
  const apiKeys={resolveEstimat:async provided=>{
    state.keyLookups++
    if(provided===keyBad)return null
    if(provided!==key)return{ok:false,key:{id:K,limitKey:K},reason:'forbidden_resource'}
    if(state.keyRefusal)return{ok:false,key:{id:K,limitKey:K},reason:state.keyRefusal}
    return{ok:true,key:{id:K,limitKey:K,source:'portal',resources:['estimat']}}
  },logCall:call=>state.journal.push(call)}
  const testWho=who=>assert.deepEqual(who,{userId:USER,email:'synthetic@example.invalid'})
  const resultBody={linkId:LINK,targetVorId:SLOT,targetVersion:'2',sourceContentToken:dto.contentToken,status:'linked',actuality:'not_released',replaced:null,url:origin+'/tenders/'+T+'?tab=package#vor-'+SLOT}
  const core={
    async listTenders(who,q){testWho(who);state.calls.push(['list',q]);if(state.listError)throw state.listError
      return{binding:{state:'not_bound',objectId:null,objectName:null},items:[],nextCursor:null}},
    async claimRequest(opts){state.calls.push(['claim',opts]);assert.equal(opts.apiKeyId,K);assert.ok(opts.canStart())
      if(state.claimError)throw state.claimError
      const prior=state.claims.get(opts.idempotencyKey)
      if(prior){if(prior.requestSha256!==opts.requestSha256)throw error('idempotency_conflict')
        if(prior.kind==='replay')return prior;throw error('idempotency_in_progress')}
      const c={kind:'claimed',apiKeyId:opts.apiKeyId,idempotencyKey:opts.idempotencyKey,requestSha256:opts.requestSha256,route:opts.route,lease:'2026-12-11T10:01:00Z'}
      state.claims.set(opts.idempotencyKey,c);return c},
    async authorizeReplay(who,t,replay){testWho(who);assert.equal(t,T);assert.equal(replay.apiKeyId,K);state.calls.push(['replay']);if(state.replayError)throw state.replayError
      return{httpStatus:replay.httpStatus,body:replay.body}},
    async preflightAttach(who,t,b){testWho(who);assert.equal(t,T);state.calls.push(['preflight',b]);if(state.preflightError)throw state.preflightError
      if(state.beforePreflight)await state.beforePreflight()},
    async attachLink(who,t,b,opts){testWho(who);assert.equal(t,T);state.calls.push(['attach',opts]);assert.ok(opts.canStart());assert.ok(opts.checkedAt instanceof Date)
      if(state.attachError)throw state.attachError
      if(opts.data.projectId!==b.estimatProjectId||opts.data.estimateId!==b.estimateId||opts.data.vorId!==b.sourceVorId)throw error('project_mismatch')
      if(opts.data.archived||opts.data.deletionMarked)throw error('source_archived')
      const out={httpStatus:b.targetVorId?200:201,body:{...resultBody,...(b.targetVorId?{replaced:{linkId:LINK,sourceVorId:id(12)}}:{})}}
      state.claims.set(opts.claim.idempotencyKey,{kind:'replay',apiKeyId:K,requestSha256:opts.claim.requestSha256,...out});
      if(state.loseAck)throw Object.assign(error('estimat_unavailable'),{commitUncertain:true})
      return out},
    async resolveCommitted(who,t,claim,opts){testWho(who);assert.equal(t,T);assert.equal(claim.apiKeyId,K);assert.equal(typeof opts.verifyActor,'function');state.calls.push(['resolveCommitted']);
      if(state.probeUnavailable)throw error('estimat_unavailable')
      const saved=state.claims.get(claim.idempotencyKey);assert.equal(saved.requestSha256,claim.requestSha256)
      return saved.kind==='replay'?{httpStatus:saved.httpStatus,body:saved.body}:null},
    async releaseClaim(claim){state.calls.push(['release',claim]);if(state.claims.get(claim.idempotencyKey)===claim)state.claims.delete(claim.idempotencyKey);return true},
    async unlink(who,link,opts){testWho(who);assert.equal(link,LINK);assert.equal(opts.expectedTargetVersion,'opaque:2');assert.ok(opts.canStart());state.calls.push(['unlink']);return{linkId:LINK,targetVorId:SLOT,targetVersion:'3',state:'ended',endReason:'unlinked'}},
  }
  runtime.integration=core
  await runtime.capability.refresh()
  const app=Fastify({logger:false})
  const limiters={authFail:createRateLimit({max:failLimit,windowMs:60_000}),estimatInboundRead:createRateLimit({max:readLimit,windowMs:60_000}),
    estimatInboundWrite:createRateLimit({max:writeLimit,windowMs:60_000}),estimatRefresh:createRateLimit({max:10,windowMs:60_000})}
  installAccess(app,{authenticate:async(req,reply)=>{
    if(req.headers.authorization!=='Bearer staff'){reply.code(401).send({error:'Войдите'});return null}
    return{user:{id:USER},who:{userId:USER,email:'synthetic@example.invalid'}}
  },limiters,openRoutes:OPEN_ROUTES,userStatus:{get:async()=>({role:'engineer',is_approved:true,is_blocked:false,counterparty_id:null})}})
  registerEstimatIntegration(app,{estimat:runtime,identity,issuer,publicOrigin:origin,apiKeys,limiters,isReadOnly:()=>state.readonly,newPortal,requestReadMs,requestWriteMs})
  await app.ready();t.after(async()=>{await runtime.stop();await app.close()})
  const request=(method,url,payload,over={})=>{
    const req={method,url,headers:headers(over),...(payload===undefined?{}:{payload})}
    return app.inject(req)
  }
  const capture=async(name,method,url,payload,over={},about='Синтетический отказ реального обработчика Tender')=>{
    const req={method,url,headers:headers(over),...(payload===undefined?{}:{payload})}
    const res=await app.inject(req);captureTenderSample(name,about,req,res);return res
  }
  return{app,runtime,state,request,capture,core}
}
const wire=(r,code,status,correlation=COR)=>{
  assert.equal(r.statusCode,status,r.body);const b=r.json()
  assert.equal(b.error,code);assert.equal(typeof b.message,'string');assert.ok(b.message.length>0)
  assert.equal(b.correlationId,correlation);assert.equal(r.headers['x-correlation-id'],correlation)
  assert.deepEqual(Object.keys(b).sort(),['correlationId','error','message',...(b.details?['details']:[])].sort())
  noLeak(r)
  return b
}

describe('Э6b: реальные HTTP-конверты и проверка полномочий',()=>{
  it('потерянный ACK финального COMMIT: только чтение точного done, исходный ответ и replay без нового чтения',async t=>{
    const f=await harness(t);f.state.loseAck=true
    const r=await f.request('POST',POST,body());assert.equal(r.statusCode,201,r.body)
    assert.equal(f.state.calls.filter(c=>c[0]==='resolveCommitted').length,1)
    const replay=await f.request('POST',POST,body());assert.equal(replay.statusCode,201,replay.body);assert.deepEqual(replay.json(),r.json())
    assert.equal(f.state.calls.filter(c=>c[0]==='attach').length,1)
    assert.equal(f.state.calls.filter(c=>c[0]==='release').length,0)
    assert.equal(f.state.requests.filter(x=>x.path.endsWith('/content')).length,1)
  })
  it('неразрешимый исход COMMIT закрывает настоящее HTTP-соединение, тот же ключ возвращает done',async t=>{
    const f=await harness(t);f.state.loseAck=true;f.state.probeUnavailable=true
    await f.app.listen({host:'127.0.0.1',port:0})
    const url='http://127.0.0.1:'+f.app.server.address().port+POST
    await assert.rejects(fetch(url,{method:'POST',headers:{...headers(),'content-type':'application/json'},body:JSON.stringify(body())}),TypeError)
    assert.equal(f.state.calls.filter(c=>c[0]==='release').length,0)
    assert.equal(f.state.calls.filter(c=>c[0]==='attach').length,1)
    const r=await f.request('POST',POST,body());assert.equal(r.statusCode,201,r.body)
    assert.deepEqual(r.json(),f.state.claims.get(IDEM).body)
  })
  it('известный откат COMMIT возвращает обычный отказ и освобождает claim',async t=>{
    const f=await harness(t);f.state.attachError=error('estimat_unavailable')
    wire(await f.request('POST',POST,body()),'estimat_unavailable',502)
    assert.equal(f.state.calls.filter(c=>c[0]==='resolveCommitted').length,0)
    assert.equal(f.state.calls.filter(c=>c[0]==='release').length,1)
  })
  it('ошибка identity SQL сохраняет первоначальный SQLSTATE без запроса mark в прерванной транзакции',async()=>{
    const identity=createIdentity({issuer,db:{}}),marks=[]
    await assert.rejects(identity.userBySubjectTx({mark:async v=>{marks.push(v)},query:async()=>{throw Object.assign(new Error('нет таблицы'),{code:'42P01'})}},issuer,SUB,{restoreMark:'user'}),{code:'42P01'})
    assert.deepEqual(marks,['auth'])
  })
  it('GET все шесть отказов §3.2, только эти коды, без сетевого чтения состава',async t=>{
    const cases={
      invalid_request:async f=>f.capture('get-refusal-invalid_request','GET',GET,undefined,{'x-actor-kc-sub':'not-uuid'}),
      api_key_invalid:async f=>f.capture('get-refusal-api_key_invalid','GET',GET,undefined,{authorization:'Bearer '+keyBad}),
      actor_unknown:async f=>f.capture('get-refusal-actor_unknown','GET',GET,undefined,{'x-actor-kc-sub':UNKNOWN}),
      actor_forbidden:async f=>f.capture('get-refusal-actor_forbidden','GET',GET,undefined,{'x-actor-kc-sub':CONTRACTOR}),
      rate_limited:async f=>{await f.request('GET',GET);return f.capture('get-refusal-rate_limited','GET',GET)},
      integration_disabled:async f=>{f.runtime.config.inbound=false;return f.capture('get-refusal-integration_disabled','GET',GET)},
    }
    for(const [code,status] of Object.entries(TENDER_LIST_REFUSALS)){
      const f=await harness(t,{readLimit:1})
      const r=await cases[code](f);wire(r,code,status)
      if(code==='rate_limited')assert.equal(r.headers['retry-after'],'60')
      assert.equal(f.state.requests.filter(x=>x.path.endsWith('/content')).length,0)
    }
  })
  it('POST все 21 отказа §3.3; ошибки предвалидации/предпроверки не вызывают EstiMat',async t=>{
    const preflight=['tender_not_found','tender_not_active','project_mismatch','object_not_enabled','target_version_conflict','replace_confirmation_required','source_already_linked']
    const external={source_changed:'409-state-conflict',source_selection_unknown:'409-vor-selection-unknown',source_not_found:'404-not-found',estimat_unavailable:'503-database-busy'}
    for(const [code,status] of Object.entries(TENDER_VOR_LINK_REFUSALS)){
      const f=await harness(t,{writeLimit:code==='rate_limited'?1:30})
      let b=body(),over={}
      if(code==='invalid_request')b=body({sourceContentToken:'bad'})
      if(code==='api_key_invalid')over={authorization:'Bearer '+keyBad}
      if(code==='actor_unknown')over={'x-actor-kc-sub':UNKNOWN}
      if(code==='actor_forbidden')over={'x-actor-kc-sub':CONTRACTOR}
      if(preflight.includes(code))f.state.preflightError=error(code,code==='target_version_conflict'?{currentTargetVersion:'opaque:18'}:
        code==='replace_confirmation_required'?{linkId:LINK,sourceVorId:id(12),sourceVorNo:42,linkedByName:'Вымышленный сотрудник'}:undefined)
      if(['target_version_conflict','replace_confirmation_required'].includes(code))b=body({targetVorId:SLOT,expectedTargetVersion:'opaque:17',name:null})
      if(code==='idempotency_in_progress'||code==='idempotency_conflict')f.state.claimError=error(code)
      if(external[code])f.state.content=sample(external[code])
      if(code==='source_changed')b=body({sourceContentToken:'sha256:'+'0'.repeat(64)})
      if(code==='source_archived'){f.state.content=sample('200-archived');const d=f.state.content.body.data;b=body({sourceVorId:d.vorId,sourceContentToken:d.contentToken,estimatProjectId:d.projectId,estimateId:d.estimateId})}
      if(code==='source_too_large')f.state.contentFetch=async()=>new Response(' ',{status:200,headers:{'content-length':String(64*1024*1024+1)}})
      if(code==='rate_limited')await f.request('POST',POST,body({sourceContentToken:'bad'}))
      if(code==='integration_disabled')f.runtime.config.inbound=false
      // Эти два образца снимаются только с настоящих занятых слотов PostgreSQL.
      const r=await (['target_version_conflict','replace_confirmation_required'].includes(code)
        ? f.request('POST',POST,b,over) : f.capture('post-refusal-'+code,'POST',POST,b,over))
      const out=wire(r,code,status)
      if(code==='idempotency_in_progress')assert.equal(r.headers['retry-after'],'5')
      if(code==='rate_limited')assert.equal(r.headers['retry-after'],'60')
      if(code==='source_too_large')assert.deepEqual(out.details,{limitBytes:32*1024*1024})
      if(code==='source_changed')assert.deepEqual(out.details,{contentToken:f.state.content.body.details.contentToken})
      if(preflight.includes(code)||['invalid_request','api_key_invalid','actor_unknown','actor_forbidden','idempotency_in_progress','idempotency_conflict','integration_disabled','rate_limited'].includes(code)){
        assert.equal(f.state.requests.filter(x=>x.path.endsWith('/content')).length,0,code)
      }
      assert.ok(!f.state.calls.some(x=>x[0]==='attach')||code==='source_archived')
      assert.equal(f.state.claims.size,0,'отказ не оставляет claim')
    }
  })
  it('формы заголовков/query/JSON, parser/bodyLimit и global zod — безопасный wire; ни одного content',async t=>{
    const f=await harness(t)
    const cases=[
      {method:'GET',url:GET+'&q=a&q=b',headers:headers()},
      {method:'GET',url:ESTIMAT_LIST_URL+'?estimatProjectId='+dto.projectId,headers:headers()},
      {method:'GET',url:GET+'&apiKey=secret',headers:headers()},
      {method:'POST',url:POST,headers:headers({'idempotency-key':'bad'}),payload:body()},
      {method:'POST',url:POST,headers:headers({'content-type':'application/json'}),payload:'{broken'},
      {method:'POST',url:POST,headers:headers({'content-type':'application/json'}),payload:'['+'0,'.repeat(20_000)+'0]'},
      {method:'POST',url:POST,headers:headers(),payload:[]},
      {method:'POST',url:POST,headers:headers(),payload:body({unitPrice:1})},
      {method:'POST',url:POST,headers:headers(),payload:body({targetVorId:SLOT,expectedTargetVersion:null})},
    ]
    for(const req of cases)wire(await f.app.inject(req),'invalid_request',400)
    const malformed=await f.request('GET',GET,undefined,{'x-correlation-id':'bad'})
    assert.equal(malformed.statusCode,400);assert.match(malformed.json().correlationId,/^[0-9a-f-]{36}$/)
    assert.equal(malformed.json().correlationId,malformed.headers['x-correlation-id'])
    assert.equal(f.state.requests.filter(x=>x.path.endsWith('/content')).length,0)
  })
  it('неверный ключ/флаг/лимит проверяются до parser; валидный ключ тратит ровно один лимит даже при ошибке JSON',async t=>{
    const f=await harness(t,{writeLimit:1})
    const malformed=over=>({method:'POST',url:POST,headers:headers({'content-type':'application/json',...over}),payload:'{broken'})
    wire(await f.app.inject(malformed({authorization:'Bearer '+keyBad})),'api_key_invalid',401)
    wire(await f.app.inject(malformed()),'invalid_request',400)
    wire(await f.request('POST',POST,body()),'rate_limited',429)
    assert.equal(f.state.keyLookups,3)
    assert.equal(f.state.calls.length,0)
    const g=await harness(t)
    g.runtime.config.inbound=false
    wire(await g.app.inject(malformed()),'integration_disabled',503)
    assert.equal(g.state.keyLookups,0)
  })
  it('потеря SQL23 в ядре не маскируется как отказ EstiMat: 503 и снимаем inbound readiness',async t=>{
    const store=createEstimatIntegrationStore({db:{read:async()=>{throw Object.assign(new Error('SECRET_SQL'),{code:'42883'})}},liveStore:{},publicOrigin:origin,isReadOnly:()=>false})
    let failure
    try{await store.preflightAttach({userId:USER},T,body())}catch(err){failure=err}
    assert.equal(failure.code,'integration_disabled');assert.equal(failure.noSchema,true)
    const f=await harness(t);f.state.attachError=failure
    wire(await f.request('POST',POST,body()),'integration_disabled',503)
    assert.equal(f.runtime.capability.inboundSchemaReady(),false)
    assert.equal(f.runtime.capability.active(),true,'live чтение Э5 не отключается')
    assert.equal(f.state.claims.size,0)
  })
  it('ключ: Bearer/X-API-Key, ошибочные/чужие/отозванные/просроченные, preblocked без lookup, журнал без секретов',async t=>{
    const f=await harness(t,{failLimit:2})
    assert.equal((await f.request('GET',GET,undefined,{authorization:undefined,'x-api-key':key})).statusCode,200)
    f.state.keyRefusal='revoked';wire(await f.request('GET',GET),'api_key_invalid',401)
    f.state.keyRefusal='expired';wire(await f.request('GET',GET),'api_key_invalid',401)
    const n=f.state.keyLookups;wire(await f.request('GET',GET),'rate_limited',429)
    assert.equal(f.state.keyLookups,n)
    assert.ok(f.state.journal.every(x=>x.resource==='estimat'&&x.keyId===K))
    assert.doesNotMatch(JSON.stringify(f.state.journal),/osp_est_|SECRET_/)
  })
  it('нет ключа, query-key, конфликт заголовков, нет sub/idem, неактивный actor; никаких вызовов content',async t=>{
    const f=await harness(t,{failLimit:20})
    wire(await f.request('GET',GET,undefined,{authorization:undefined}),'api_key_invalid',401)
    wire(await f.request('GET',GET+'&key='+keyBad,undefined,{authorization:undefined}),'api_key_invalid',401)
    wire(await f.request('GET',GET,undefined,{'x-api-key':keyBad}),'api_key_invalid',401)
    wire(await f.request('GET',GET,undefined,{'x-api-key':'rates-key',authorization:undefined}),'api_key_invalid',401)
    wire(await f.request('GET',GET,undefined,{'x-actor-kc-sub':undefined}),'invalid_request',400)
    wire(await f.request('GET',GET,undefined,{'x-actor-kc-sub':BLOCKED}),'actor_unknown',403)
    wire(await f.request('POST',POST,body(),{'idempotency-key':undefined}),'invalid_request',400)
    assert.equal(f.state.requests.filter(x=>x.path.endsWith('/content')).length,0)
    assert.equal(f.state.calls.length,0)
  })
  it('одна свежая проверка expectedToken, реальный who, replay original status и повторная авторизация; отказ освобождает claim',async t=>{
    const f=await harness(t)
    const first=await f.request('POST',POST,body())
    assert.equal(first.statusCode,201,first.body)
    const content=f.state.requests.filter(x=>x.path.endsWith('/content'));assert.equal(content.length,1)
    assert.equal(new URLSearchParams(content[0].query).get('expectedToken'),dto.contentToken)
    assert.equal(content[0].headers['if-none-match'],undefined)
    const replay=await f.request('POST',POST,body())
    assert.equal(replay.statusCode,201);assert.deepEqual(replay.json(),first.json())
    assert.equal(f.state.requests.filter(x=>x.path.endsWith('/content')).length,1)
    f.state.replayError=error('tender_not_found');wire(await f.request('POST',POST,body()),'tender_not_found',404)
    assert.ok(!Object.hasOwn(replay.json(),'apiKeyId'))
    wire(await f.request('POST',POST,body({actorName:'Другое имя'})),'idempotency_conflict',422)
    // Изменение отображаемого имени не меняет identity mapping; замена actor в ожидании HTTP — отказ.
    f.state.replayError=null;f.state.contentFetch=async()=>{f.state.actorUser=id(123);return response(200,regular.body,regular.headers)}
    wire(await f.request('POST',POST,body(),{'idempotency-key':id(13)}),'actor_unknown',403)
    assert.ok(!f.state.claims.has(id(13)))
  })
  it('срок команды и read-only препятствуют запуску content после предвалидации; без частичной записи',async t=>{
    const f=await harness(t,{requestWriteMs:30})
    f.state.beforePreflight=()=>tick(50)
    wire(await f.request('POST',POST,body()),'estimat_unavailable',502)
    assert.equal(f.state.requests.filter(x=>x.path.endsWith('/content')).length,0)
    assert.equal(f.state.claims.size,1,'истёкший общий срок не продлеваем ради уборки аренды')
    const g=await harness(t)
    g.state.beforePreflight=()=>{g.state.readonly=true}
    wire(await g.request('POST',POST,body()),'integration_disabled',503)
    assert.equal(g.state.requests.filter(x=>x.path.endsWith('/content')).length,0)
    assert.equal(g.state.claims.size,0)
  })
  it('реальное ядро claim повторяет срок/доступность после получения соединения и до DML',async()=>{
    const signal=new AbortController();let canStart=true,queries=0
    const store=createEstimatIntegrationStore({db:{write:async(_who,fn)=>{
      canStart=false;signal.abort();return fn({query:async()=>{queries++;assert.fail('SQL после отмены')}})
    }},liveStore:{},publicOrigin:origin,isReadOnly:()=>false})
    await assert.rejects(store.claimRequest({apiKeyId:K,idempotencyKey:IDEM,requestSha256:'a'.repeat(64),route:'vor-links',correlationId:COR,
      signal:signal.signal,canStart:()=>canStart}),{code:'integration_disabled'})
    assert.equal(queries,0)
  })
  it('OSP только unlink с правом сотрудника, независимо от inbound; старый портал без inbound routes',async t=>{
    const f=await harness(t);f.runtime.config.inbound=false
    assert.equal(f.app.hasRoute({method:'HEAD',url:ESTIMAT_LIST_URL}),false)
    assert.equal((await f.request('HEAD',GET)).statusCode,404)
    const r=await f.app.inject({method:'POST',url:UNLINK,headers:{authorization:'Bearer staff'},payload:{expectedTargetVersion:'opaque:2'}})
    assert.equal(r.statusCode,200,r.body);assert.equal(r.json().state,'ended')
    assert.equal(f.state.requests.filter(x=>x.path.endsWith('/content')).length,0)
    assert.equal((await f.app.inject({method:'POST',url:UNLINK,payload:{expectedTargetVersion:'opaque:2'}})).statusCode,401)
    const old=await harness(t,{newPortal:false})
    assert.equal(old.app.hasRoute({method:'GET',url:ESTIMAT_LIST_URL}),false)
    assert.equal(old.app.hasRoute({method:'HEAD',url:ESTIMAT_LIST_URL}),false)
    assert.equal((await old.request('GET',GET)).statusCode,404);assert.equal((await old.request('POST',POST,body())).statusCode,404)
  })
})

describe('F6: курсор входящего списка — отпечаток поиска вместо текста, ≤ 296 знаков',()=>{
  // Прод EstiMat до хотфикса курсора принимает не больше 500 знаков. Худший допустимый курсор v:2:
  // UUID ×3, отпечаток 22 знака, время с микросекундами и +00:00 — ровно 296 знаков при любом q.
  const MAX_CURSOR=296
  const Q=Array.from({length:300},(_,i)=>'абвгдежзийклмнопрстуфхцчшщъыьэюя'[i%32]).join('')
  const OBJ=id(20),AT='2026-12-01T12:00:00.123456+00:00'
  const row=n=>({tenderId:id(100+n),createdAt:AT,number:String(n),name:Q,status:'Подготовка ВОР',department:null,canAttach:true,vors:[]})
  const fake=(extra={})=>{
    const calls=[]
    const store=createEstimatIntegrationStore({db:{read:async(_who,fn)=>fn({query:async(_sql,args)=>{calls.push(args)
      return{rows:[{r:{...extra,binding:{state:'bound',objectId:OBJ,objectName:'Объект'},items:Array.from({length:51},(_,i)=>row(i))}}]}}})},
    liveStore:{},publicOrigin:origin,isReadOnly:()=>false})
    return{calls,list:(query={},project=dto.projectId)=>store.listTenders({userId:USER},{estimatProjectId:project,...query})}
  }
  const decode=c=>JSON.parse(Buffer.from(c,'base64url').toString('utf8'))
  const encode=o=>Buffer.from(JSON.stringify(o),'utf8').toString('base64url')
  it('q из 300 кириллических знаков: курсор v:2 ≤ 296 знаков без текста поиска, вторая страница по нему',async()=>{
    const f=fake(),first=await f.list({q:Q})
    assert.equal(first.items.length,50)
    assert.ok(first.nextCursor.length<=MAX_CURSOR,'длина курсора '+first.nextCursor.length)
    assert.equal(first.nextCursor.length,MAX_CURSOR,'худший случай записан в тест')
    const c=decode(first.nextCursor)
    assert.deepEqual(Object.keys(c).sort(),['at','id','objectId','projectId','qh','v'])
    assert.equal(c.v,2);assert.match(c.qh,/^[A-Za-z0-9_-]{22}$/)
    assert.ok(!JSON.stringify(c).includes(Q.slice(0,8)),'текст поиска не попадает в курсор')
    assert.equal((await f.list({cursor:(await f.list()).nextCursor})).items.length,50,'пустой q тоже даёт рабочий курсор')
    const q2=Q.slice(0,290),c2=(await f.list({q:q2})).nextCursor
    f.calls.length=0
    await f.list({q:'  '+q2+'  ',cursor:c2})
    assert.deepEqual(f.calls[0],[dto.projectId,q2,AT,id(149),OBJ],'q сравнивается после обрезки пробелов, как в SQL')
  })
  it('чужой q, проект или подделанный отпечаток — invalid_request',async()=>{
    const f=fake(),first=await f.list({q:Q}),c=decode(first.nextCursor)
    await assert.rejects(f.list({q:Q.slice(1),cursor:first.nextCursor}),{code:'invalid_request'})
    await assert.rejects(f.list({cursor:first.nextCursor}),{code:'invalid_request'})
    await assert.rejects(f.list({q:Q,cursor:first.nextCursor},id(21)),{code:'invalid_request'})
    for(const bad of [{...c,qh:c.qh.slice(0,21)+(c.qh.endsWith('A')?'B':'A')},{...c,qh:c.qh+'A'},{...c,v:1},{...c,v:3},{...c,q:Q},
      Object.fromEntries(Object.entries({...c,q:Q}).filter(([k])=>k!=='qh'))])
      await assert.rejects(f.list({q:Q,cursor:encode(bad)}),{code:'invalid_request'},JSON.stringify(bad).slice(0,80))
    assert.equal(f.calls.length,1,'отклонённый курсор не доходит до SQL')
  })
  it('прежний v:1 с текстом поиска отклоняется как любой неверный курсор; v:2 работает',async()=>{
    const f=fake(),first=await f.list({q:Q}),c=decode(first.nextCursor)
    const refusal=cursor=>f.list({q:Q,cursor}).then(()=>assert.fail('курсор принят'),e=>({code:e.code,status:e.status,message:e.message}))
    f.calls.length=0
    const garbage=await refusal('invalid')
    assert.deepEqual([garbage.code,garbage.status],['invalid_request',400])
    const v1={v:1,projectId:c.projectId,q:Q,objectId:c.objectId,at:c.at,id:c.id}
    assert.deepEqual(await refusal(encode(v1)),garbage,'v:1 того же поиска и проекта')
    assert.deepEqual(await refusal(encode({...v1,qh:c.qh})),garbage,'v:1 с отпечатком')
    assert.equal(f.calls.length,0,'отклонённый курсор не доходит до SQL')
    assert.equal((await f.list({q:Q,cursor:first.nextCursor})).items.length,50)
    assert.deepEqual(f.calls[0],[dto.projectId,Q,AT,id(149),OBJ])
  })
  it('подразделение не меняет курсор; без признака функции БД нет ни division, ни divisions',async()=>{
    const old=await fake().list({q:Q}),now=await fake({hasDivision:true}).list({q:Q})
    assert.equal('divisions' in old,false);assert.ok(old.items.every(t=>!('division' in t)))
    assert.equal(now.divisions[0].code,'monolith');assert.ok(now.items.every(t=>t.division===null))
    assert.equal(now.nextCursor,old.nextCursor)
  })
})
