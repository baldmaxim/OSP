import { describe,it } from 'node:test'
import assert from 'node:assert/strict'
import { createEstimatClient } from '../../src/api/estimatClient.js'
import { mergeLiveVorTree, liveCounts, liveActions, liveSlotFromHash, liveVorHref, lastReleaseOf, canViewLivePrices,
  liveNotifications, estimateVersionFor, releaseRequestKey, finishReleaseRequest, canShowLivePrices, beginReleaseIntent, finishReleaseIntent, observeReleaseIntents, releasePointerMatches, confirmedAcknowledgement, observedPublication, currentPublicationSignature, freshLiveLink, nextLiveExpiry, freshLiveDetail, liveBadge, sameLiveDetailState } from '../../src/utils/estimatLiveUiModel.js'
import { loadEstimatNotifications } from '../../src/services/estimatLive.js'
import { parseTabParam, tabSummaries } from '../../src/utils/tenderScreenModel.js'

const id='11111111-1111-4111-8111-111111111111'
describe('Внутренний клиент EstiMat',()=>{
  it('точные пути, токен сессии, ожидаемые версии и ключ повторной команды',async()=>{
    const calls=[]
    const api=createEstimatClient({getToken:async()=> 'test-token',fetchImpl:async(url,opt)=>{calls.push({url,...opt});return new Response('{}',{status:200})}})
    const signal=new AbortController().signal
    await api.summary(id,{signal});await api.detail(id,{baseline:'release',signal});await api.refresh(id)
    await api.acknowledge(id,'token');await api.unlink(id,'4')
    await api.createRelease(id,{expectedContentToken:'token',batchId:id},{idempotencyKey:id})
    await api.publish(id,'5');await api.loadEstimate(id,{expectedTargetVersion:'6',expectedEstimateVersion:null,estimateName:'ВОР'})
    await api.downloadRelease(id);await api.status();await api.projects({objectId:id,q:'А Б'})
    await api.setBinding(id,id);await api.setLive(id,true);await api.deleteBinding(id);await api.notifications({cursor:'next'})
    assert.equal(calls[0].url,`/api/estimat/tenders/${id}/live`)
    assert.equal(calls[0].headers.authorization,'Bearer test-token')
    assert.equal(calls[0].signal,signal)
    assert.equal(calls[1].url,`/api/estimat/links/${id}/live?baseline=release`)
    assert.equal(calls[2].url,`/api/estimat/tenders/${id}/live/refresh`)
    assert.equal(calls[3].url,`/api/estimat/links/${id}/acknowledge`)
    assert.deepEqual(JSON.parse(calls[3].body),{expectedContentToken:'token'})
    assert.equal(calls[4].url,`/api/estimat/links/${id}/unlink`)
    assert.equal(calls[5].headers['Idempotency-Key'],id)
    assert.deepEqual(JSON.parse(calls[5].body),{expectedContentToken:'token',batchId:id})
    assert.deepEqual(JSON.parse(calls[6].body),{expectedTargetVersion:'5'})
    assert.deepEqual(JSON.parse(calls[7].body),{expectedTargetVersion:'6',expectedEstimateVersion:null,estimateName:'ВОР'})
    assert.match(calls[8].url,/\/download$/);assert.equal(calls[10].url,`/api/estimat/admin/projects?objectId=${id}&q=%D0%90+%D0%91`)
    assert.deepEqual(calls.slice(11,14).map(c=>c.method),['PUT','PATCH','DELETE'])
    assert.equal(calls[14].url,'/api/estimat/notifications?cursor=next')
    assert.ok(calls.every(c=>c.credentials==='same-origin'))
  })
  it('безопасные ошибки, старый портал и отмена без текста тела/ключа',async()=>{
    const api=createEstimatClient({fetchImpl:async()=>new Response(JSON.stringify({code:'conflict',error:'СЕКРЕТ',details:{currentTargetVersion:'4',priceToken:'СЕКРЕТ'}}),{status:409})})
    await assert.rejects(api.summary(id),e=>e.status===409&&e.code==='conflict'&&e.details.currentTargetVersion==='4'&&!JSON.stringify(e.details).includes('СЕКРЕТ')&&!e.message.includes('СЕКРЕТ'))
    const old=createEstimatClient({fetchImpl:async()=>new Response('<html>старый</html>',{status:404})})
    await assert.rejects(old.summary(id),e=>e.unavailable&&e.status===404)
    const abort=new AbortController();abort.abort()
    await assert.rejects(api.summary(id,{signal:abort.signal}),{name:'AbortError'})
  })
})
describe('Модель живого слота',()=>{
  const token='sha256:'+'2'.repeat(64),priorToken='sha256:'+'1'.repeat(64),checked=Date.now()
  const release={releaseId:'latest',seq:2,publicationChecked:true,publicationError:null,empty:false,publishedAt:'old'}
  const link={linkId:'l',tenderId:'t',objectId:'o',current:true,state:'active',fresh:true,actuality:'changed',source:{status:'ok',hasPayload:true,contentToken:token,okAt:new Date(checked).toISOString(),intervalMultiplier:1},releasedToken:priorToken,lastReleaseId:'latest',releases:[{releaseId:'higher',seq:99},release]}
  const slot={slotId:id,name:'Корпус',estimateName:'А',targetVersion:'3',currentPublication:{publicationId:'pub',releaseId:'other',s3DocumentId:'doc',publishedAt:'now'},links:[link]}
  const summary={tenderId:'t',objectId:'o',intervalSec:300,enabled:true,canEdit:true,publicationReady:true,publicationEnabled:true,publicationStorageReady:true,canPublish:true,canLoad:true,readOnly:false,status:'Подготовка ВОР',binding:{liveEnabled:true},slots:[slot]}
  const detail={enabled:true,intervalSec:300,tender:summary,slot,link,baseline:'ack',diff:{tokenChanged:true},content:{contentToken:token}}
  it('состав загруженных документов один раз, pointer не max seq, ссылка после F5',()=>{
    assert.deepEqual(mergeLiveVorTree(['А','Б'],[{estimate_name:'А'},{estimate_name:'Б'}],[slot,{slotId:'x',name:'Новая',links:[]}]).map(r=>[r.key,r.count]),[['live:'+id,1],['Б',1],['live:x',null]])
    assert.equal(lastReleaseOf(link),release)
    const current={...link,actuality:'actual',releasedToken:token}
    assert.equal(liveBadge(current,300,checked).text,'Совпадает с выпуском №2')
    assert.deepEqual(liveCounts(summary),{live:1,attention:1})
    assert.equal(liveSlotFromHash('#vor-'+id),id)
    assert.equal(liveVorHref('t',id),'/tenders/t?tab=package#vor-'+id)
    assert.deepEqual(parseTabParam({tab:'package'}),{tab:'pkg',sub:'vor'})
    assert.match(tabSummaries({live:liveCounts(summary)}).pkg.text,/живых 1.*требуют внимания 1/)
  })
  it('действия разделены; readonly, stale, frozen unlink, повтор публикации, пустой выпуск',()=>{
    const get=(over={})=>liveActions({summary,slot,link,detail,canEdit:true,...over})
    assert.equal(get().acknowledge,true);assert.equal(get().release,true);assert.equal(get().publish,true);assert.equal(get().load,true)
    assert.equal(get().publication,slot.currentPublication)
    assert.equal(get({slot:{...slot,currentPublication:null}}).publication,null)
    assert.equal(get({slot:{...slot,currentPublication:{releaseId:'latest'}}}).publication,undefined)
    assert.equal(get({slot:{...slot,currentPublication:{publicationId:'pub',releaseId:'latest',s3DocumentId:'doc',publishedAt:'now'}}}).publish,false)
    assert.equal(get({slot:{...slot,currentPublication:undefined}}).publish,false)
    assert.equal(get({slot:(({currentPublication,...rest})=>rest)(slot)}).publish,false)
    assert.equal(get({link:{...link,fresh:false}}).acknowledge,false)
    assert.equal(get({summary:{...summary,readOnly:true}}).load,false)
    assert.equal(get({summary:{...summary,status:'Приостановка тендера'}}).unlink,false)
    assert.equal(get({link:{...link,state:'frozen',current:false}}).unlink,true)
    assert.equal(get({link:{...link,state:'frozen',current:false}}).release,false)
    const empty={...link,releases:[{...release,empty:true,publicationError:'empty'}]}
    assert.equal(get({link:empty}).publish,false);assert.equal(get({link:empty}).load,true)
    assert.equal(get({detail:{...detail,baseline:'release'}}).acknowledge,false)
    assert.equal(get({detail:{...detail,diff:{},link:{...link,acknowledgedToken:token}}}).acknowledge,false)
    assert.equal(canShowLivePrices(summary,slot,link,detail),true)
    assert.equal(canShowLivePrices(summary,slot,{...link,fresh:false},detail),false)
    assert.equal(canShowLivePrices(summary,slot,link,{...detail,content:{contentToken:'other'}}),false)
    assert.equal(canShowLivePrices(summary,slot,link,{...detail,content:{contentToken:token,archived:true}}),false)
    assert.deepEqual(mergeLiveVorTree(['А'],[{estimate_name:'А'}],[{...slot,links:[{...link,state:'ended',current:false}]}]).map(r=>[r.key,r.count]),[['А',1],['live:'+id,null]])
    assert.equal(get({canEdit:false}).refresh,true);assert.equal(get({canEdit:false}).release,false)
  })
  it('свежесть по часам: строгая граница +1мс, множитель интервала, более ранняя деталь и независимый готовый выпуск',()=>{
    const boundary=checked+600_000
    assert.equal(freshLiveLink(link,300,boundary),true)
    assert.equal(freshLiveLink(link,300,boundary+1),false)
    assert.equal(nextLiveExpiry([link],300,boundary),boundary+1)
    assert.equal(nextLiveExpiry([link],300,boundary+1),null)
    assert.equal(freshLiveLink({...link,fresh:false},300,checked),false)
    assert.equal(freshLiveLink(link,undefined,checked),false)
    const suspended={...link,source:{...link.source,intervalMultiplier:3}}
    assert.equal(freshLiveLink(suspended,300,checked+1_800_000),true)
    assert.equal(freshLiveLink(suspended,300,checked+1_800_001),false)
    const earlier={...detail,link:{...link,source:{...link.source,okAt:new Date(checked-1000).toISOString()}}}
    assert.equal(freshLiveDetail(summary,slot,link,earlier,boundary-1000),true)
    assert.equal(freshLiveDetail(summary,slot,link,earlier,boundary-999),false)
    assert.equal(canShowLivePrices(summary,slot,link,earlier,boundary-999),false)
    const result=liveActions({summary,slot,link,detail:earlier,canEdit:true,now:boundary-999})
    assert.equal(result.acknowledge,false);assert.equal(result.release,false)
    assert.equal(result.publish,true);assert.equal(result.load,true)
    assert.equal(liveBadge({...link,actuality:'actual'},300,boundary+1).text,'Данные не актуализированы')
    const actual={...summary,slots:[{...slot,links:[{...link,actuality:'actual'}]}]}
    assert.deepEqual(liveCounts(actual,boundary),{live:1,attention:0})
    assert.deepEqual(liveCounts(actual,boundary+1),{live:1,attention:1})
  })
  it('локальный выпуск: права/схема/хранилище отдельно от внешнего ключа и детали',()=>{
    const offline={...summary,enabled:false,canEdit:false}
    const get=(over={})=>liveActions({summary:offline,slot,link,detail:null,detailConfirmed:false,canEdit:true,...over})
    assert.equal(get().publish,true);assert.equal(get().load,true)
    assert.equal(get().release,false);assert.equal(get().acknowledge,false);assert.equal(get().refresh,false)
    for(const changes of [{publicationReady:false},{publicationEnabled:false},{publicationReady:undefined},{canLoad:undefined,canPublish:undefined},{readOnly:true},{status:'Приостановка тендера'}]){
      const result=get({summary:{...offline,...changes}})
      assert.equal(result.publish,false);assert.equal(result.load,false)
    }
    const noStorage=get({summary:{...offline,publicationStorageReady:false,canPublish:false}})
    assert.equal(noStorage.publish,false);assert.equal(noStorage.load,true)
    for(const over of [{detailDenied:true},{busy:true},{slot:{...slot,targetVersion:'2'}},{summary:{...offline,slots:[]}}]){
      assert.equal(get(over).publish,false);assert.equal(get(over).load,false)
    }
    const unchecked={...link,releases:[{...release,publicationChecked:false}]}
    assert.equal(get({link:unchecked}).load,false)
    const emptyChecked={...link,releases:[{...release,empty:true,publicationError:'empty'}]}
    assert.equal(get({link:emptyChecked}).load,true)
    assert.equal(get({canLoad:false}).load,false)
    assert.equal(get({canLoad:false}).publish,true)
    assert.equal(get({canEdit:false}).publish,false)
    const event={publicationId:'new',releaseId:'latest',s3DocumentId:'doc',publishedAt:'now'}
    const actual={slots:[{...slot,currentPublication:event}]}
    assert.equal(observedPublication(actual,id,'latest',{previousId:'old',requireNew:true}),true)
    assert.equal(observedPublication(actual,id,'latest',{previousId:'new',requireNew:true}),false)
    assert.equal(observedPublication(actual,id,'latest',{resultId:'different'}),false)
    assert.equal(observedPublication(actual,id,'different'),false)
    const signature=source=>currentPublicationSignature({...summary,slots:source})
    assert.equal(signature([slot,{slotId:'other',currentPublication:null}]),signature([{slotId:'other',currentPublication:null},slot]))
    assert.notEqual(signature([slot]),signature([{...slot,currentPublication:event}]))
    assert.equal(signature([{...slot,currentPublication:undefined}]),null)
    assert.equal(currentPublicationSignature({...summary,publicationReady:false}),null)
  })
  it('цену скрываем при предпросмотре и чужом объекте, версия из метаданных включая пустую',()=>{
    assert.equal(canViewLivePrices({allowed:true,previewActive:false,scopeIds:['o'],objectId:'o'}),true)
    assert.equal(canViewLivePrices({allowed:true,previewActive:true,scopeIds:['o'],objectId:'o'}),false)
    assert.equal(canViewLivePrices({allowed:true,scopeIds:['x'],objectId:'o'}),false)
    assert.equal(estimateVersionFor([{id:'v',estimate_name:'А',superseded_at:null,rows_count:0}],'А'),'v')
    assert.equal(estimateVersionFor([],'А'),null)
  })
  it('один ключ запроса на тот же fingerprint даже после смены слота',()=>{
    const storage=new Map(), adapter={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}
    let n=0
    const makeId=()=>`11111111-1111-4111-8111-${String(++n).padStart(12,'0')}`
    const options={storage:adapter,makeId}
    const first=releaseRequestKey('actor:link:token',options)
    assert.equal(releaseRequestKey('actor:link:token',options),first)
    assert.notEqual(releaseRequestKey('actor:link:other-token',options),first)
    finishReleaseRequest('actor:link:token',first,{storage:adapter})
    assert.notEqual(releaseRequestKey('actor:link:token',options),first)
  })
  it('одна незавершённая команда связи: потеря ответа, новая версия/пакет и внешний указатель',()=>{
    const memory=new Map(),storage={getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)}
    let n=0
    const options={storage,makeId:()=>`11111111-1111-4111-8111-${String(++n).padStart(12,'0')}`}
    const base={linkId:'id',current:true,state:'active',lastReleaseId:'base',releasedToken:'base-token'}
    const begin=(token,link=base,batchId=null)=>beginReleaseIntent({accessKey:'actor',token,link,batchId},options)
    const observe=link=>observeReleaseIntents({slots:[{links:[link]}]},'actor',options)
    const a=begin('A');assert.equal(begin('A'),a)
    const pointerA={...base,lastReleaseId:'release-A',releasedToken:'A'}
    observe(pointerA);assert.equal(begin('A',pointerA),a,'потерян свой ответ, ключ сохраняется')
    const b=begin('B',pointerA);assert.notEqual(b,a)
    finishReleaseIntent(base.linkId,b,options)
    const pointerB={...base,lastReleaseId:'release-B',releasedToken:'B'}
    const again=begin('A',pointerB);assert.notEqual(again,a)
    observe(pointerA);assert.equal(begin('A',pointerA),again)
    observe(pointerB);observe(pointerA)
    assert.notEqual(begin('A',pointerA),again,'после наблюдения иного указателя старый replay недопустим')
    const batch=begin('A',pointerA,'batch');assert.notEqual(batch,again)
    assert.equal(begin('A',pointerA,'batch'),batch)
    assert.notEqual(begin('A',pointerA),batch,'одиночная команда заменяет пакетную')
    const summaryOf=links=>({slots:[{slotId:'slot',links}]})
    assert.equal(releasePointerMatches(summaryOf([pointerB]),'slot',base.linkId,'release-A'),false)
    assert.equal(releasePointerMatches(summaryOf([pointerB]),'slot',base.linkId,'release-B'),true)
    assert.equal(releasePointerMatches(summaryOf([pointerB]),'other-slot',base.linkId,'release-B'),false)
    assert.equal(releasePointerMatches(summaryOf([{...pointerB,current:false,state:'ended'},{...pointerA,linkId:'replacement'}]),'slot',base.linkId,'release-B'),false)
  })
  it('quota и отказ getter: память после сбоя важнее устаревшего sessionStorage у выпуска и пакета',async()=>{
    const persisted=new Map();let quota=false,n=700
    const storage={getItem:k=>persisted.get(k),setItem:(k,v)=>{if(quota)throw new Error('QuotaExceeded');persisted.set(k,v)}}
    const makeId=()=>`11111111-1111-4111-8111-${String(++n).padStart(12,'0')}`
    const opts={storage,makeId}, link={linkId:'quota-link',lastReleaseId:'r',releasedToken:'base'}
    const begin=token=>beginReleaseIntent({link,accessKey:'user',token},opts)
    const a=begin('A'),batch=releaseRequestKey('quota-batch',opts)
    quota=true
    const b=begin('B');assert.notEqual(a,b);assert.equal(begin('B'),b)
    finishReleaseIntent(link.linkId,b,opts);assert.notEqual(begin('B'),b)
    assert.notEqual(begin('A'),a,'старый сохранённый ключ не возвращается')
    assert.equal(releaseRequestKey('quota-batch',opts),batch)
    finishReleaseRequest('quota-batch',batch,opts)
    const next=releaseRequestKey('quota-batch',opts);assert.notEqual(next,batch);assert.equal(releaseRequestKey('quota-batch',opts),next)
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage')
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,get(){throw new Error('Access denied')}})
    try{
      const pending=()=>beginReleaseIntent({link:{...link,linkId:'getter-link'},accessKey:'user',token:'start'},{makeId})
      const key=pending();assert.equal(pending(),key)
      finishReleaseIntent('getter-link',key);assert.notEqual(pending(),key)
      const batchKey=releaseRequestKey('getter-batch',{makeId});assert.equal(releaseRequestKey('getter-batch',{makeId}),batchKey)
      finishReleaseRequest('getter-batch',batchKey);assert.notEqual(releaseRequestKey('getter-batch',{makeId}),batchKey)
    }finally{if(descriptor)Object.defineProperty(globalThis,'sessionStorage',descriptor);else delete globalThis.sessionStorage}
    // Новый экземпляр модуля имитирует страницу: getter сначала доступен,
    // затем storage теряет право/квоту. Уже начатая попытка остаётся в памяти.
    const fresh=await import('../../src/utils/estimatLiveUiModel.js?late-getter-test')
    let getterDenied=false
    quota=false
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,get(){if(getterDenied)throw new Error('Access denied');return storage}})
    try{
      const beginLate=()=>fresh.beginReleaseIntent({link:{...link,linkId:'late-getter'},accessKey:'user',token:'same'},{makeId})
      const key=beginLate();getterDenied=true;quota=true
      assert.equal(beginLate(),key);fresh.finishReleaseIntent('late-getter',key);assert.notEqual(beginLate(),key)
    }finally{if(descriptor)Object.defineProperty(globalThis,'sessionStorage',descriptor);else delete globalThis.sessionStorage}
  })
  it('прежняя деталь годна при фоновом перечитывании только при том же состоянии связи', () => {
    const later = new Date(checked + 1000).toISOString()
    assert.equal(sameLiveDetailState({ ...link, source: { ...link.source, checkedAt: later, okAt: later } }, detail), true, 'новое время проверки — не сброс')
    for (const changed of [
      { ...link, source: { ...link.source, contentToken: priorToken } },
      { ...link, source: { ...link.source, status: 'error' } },
      { ...link, source: { ...link.source, archived: true } },
      { ...link, acknowledgedToken: token },
      { ...link, releasedToken: token },
      { ...link, lastReleaseId: 'newer' },
      { ...link, priceChanged: true },
      { ...link, linkId: 'другая' },
    ]) assert.equal(sameLiveDetailState(changed, detail), false)
    assert.equal(sameLiveDetailState(link, null), false)
  })
  it('отметка принятия только при подтверждённом ACK, без новых отличий',()=>{
    const acknowledged={...link,acknowledgedAt:'now',acknowledgedToken:token,releasedToken:priorToken}
    const accepted={...detail,link:acknowledged,basis:{contentToken:token},diff:{}}
    assert.equal(confirmedAcknowledgement(summary,slot,acknowledged,accepted),true)
    assert.equal(confirmedAcknowledgement(summary,slot,{...acknowledged,acknowledgedAt:null},accepted),false)
    assert.equal(confirmedAcknowledgement(summary,slot,acknowledged,{...accepted,diff:{headerChanges:[{}]}}),false)
    assert.equal(confirmedAcknowledgement(summary,slot,acknowledged,{...accepted,baseline:'release'}),false)
  })
  it('уведомления одним курсором, scope/read key, никаких цен',async()=>{
    const rows=[{linkId:id,slotId:id,tenderId:'t',objectId:'o',contentToken:'t',changeKey:'meta',slotName:'ВОР',prices:{secret:1}}]
    const calls=[]
    const got=await loadEstimatNotifications({notifications:async({cursor})=>{calls.push(cursor);return cursor?{items:rows,nextCursor:null}:{items:rows,nextCursor:'n'}}})
    assert.deepEqual(calls,[null,'n'])
    const mapped=liveNotifications(got,['o']);assert.equal(mapped.length,1);assert.equal(mapped[0].key,'estimat_vor:'+id+':meta');assert.doesNotMatch(JSON.stringify(mapped),/prices|secret/)
    assert.equal(liveNotifications(got,['other']).length,0)
  })
})
