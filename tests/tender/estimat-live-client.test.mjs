import { describe,it } from 'node:test'
import assert from 'node:assert/strict'
import { createEstimatClient, ESTIMAT_ERROR_TEXT } from '../../src/api/estimatClient.js'
import { mergeLiveVorTree, liveCounts, liveActions, liveSlotFromHash, liveVorHref, lastReleaseOf, canViewLivePrices,
  liveNotifications, estimateVersionFor, releaseRequestKey, finishReleaseRequest, canShowLivePrices, beginReleaseIntent, finishReleaseIntent, observeReleaseIntents, releasePointerMatches, confirmedAcknowledgement, observedPublication, currentPublicationSignature, freshLiveLink, nextLiveExpiry, freshLiveDetail, liveBadge, sameLiveDetailState,
  releaseBookReady, releaseBookReason, estimatNameKey, estimatUnitConflicts, estimatUnitWarning, ESTIMAT_BOOK_GENERATOR_VERSION, isEstimatBookRelease,
  releaseOriginLabel, releaseHeaderHint } from '../../src/utils/estimatLiveUiModel.js'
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

  // Отказы выпуска из книги EstiMat: тексты по коду и деталям (details.kpRow/reason/retryAfter), только безопасные поля.
  const refuse=async(status,body)=>{
    const api=createEstimatClient({fetchImpl:async()=>new Response(JSON.stringify(body),{status})})
    try{await api.createRelease(id,{expectedContentToken:'token'},{idempotencyKey:id})}catch(error){return error}
    assert.fail('ожидался отказ')
  }
  it('unsupported_content: строка «КП» и причина из деталей; неверные или неполные детали — общий текст',async()=>{
    const reasons={total_word:'начинается с «Итого» или «Всего»',digits_only:'только цифры',header_word:'содержит слово «наименование»'}
    for(const [reason,text] of Object.entries(reasons)){
      const error=await refuse(422,{code:'unsupported_content',error:'СЕКРЕТ',details:{kpRow:14,reason}})
      assert.equal(error.message,`Строка 14 листа «КП»: наименование не читается кабинетом подрядчика (${text}) — измените его в EstiMat`)
      assert.equal(error.status,422);assert.equal(error.code,'unsupported_content');assert.equal(error.unavailable,false)
      assert.deepEqual(error.details,{reason,kpRow:14})
    }
    const general='Состав нельзя сохранить без искажения'
    assert.equal(ESTIMAT_ERROR_TEXT.unsupported_content,general)
    for(const details of [undefined,null,{},[],'строка',{kpRow:3},{reason:'total_word'},{kpRow:3,reason:'unknown_reason'},{kpRow:3,reason:'constructor'},{kpRow:3,reason:'__proto__'},
      {kpRow:0,reason:'total_word'},{kpRow:-2,reason:'total_word'},{kpRow:1.5,reason:'total_word'},{kpRow:'7',reason:'total_word'},{kpRow:null,reason:'digits_only'},
      {kpRow:Number.NaN,reason:'digits_only'},{kpRow:Infinity,reason:'digits_only'},{kpRow:2**60,reason:'digits_only'},{kpRow:5,reason:{total_word:1}},{kpRow:5,reason:'x'.repeat(200)}]){
      const error=await refuse(422,{code:'unsupported_content',details})
      assert.equal(error.message,general,JSON.stringify(details))
      assert.ok(!('kpRow' in (error.details||{}))||Number.isSafeInteger(error.details.kpRow)&&error.details.kpRow>=1,JSON.stringify(details))
    }
    // Наименования и значения ячеек в ошибку не попадают: лишние поля деталей отбрасываются.
    const error=await refuse(422,{code:'unsupported_content',details:{kpRow:9,reason:'digits_only',name:'ЯЧЕЙКА',values:['ЯЧЕЙКА']}})
    assert.ok(!JSON.stringify(error.details).includes('ЯЧЕЙКА'));assert.ok(!error.message.includes('ЯЧЕЙКА'))
  })
  it('book_too_heavy, book_not_in_api, verification_failed, release_busy, release_deadline, source_too_large: тексты контракта; интеграция не «выключена»',async()=>{
    const cases=[
      [422,'book_too_heavy','Книга EstiMat слишком тяжела для кабинета подрядчика — разделите ВОР в EstiMat'],
      [503,'book_not_in_api','EstiMat пока не отдаёт книгу ВОР — выпуск недоступен'],
      [503,'verification_failed','Не удалось проверить книгу EstiMat — повторите позже'],
      [503,'release_busy','Формируется другой выпуск — повторите позже'],
      [503,'release_deadline','Не хватило времени сформировать выпуск — повторите позже'],
      [413,'source_too_large','Книга или состав EstiMat больше допустимого предела — разделите ВОР в EstiMat'],
    ]
    for(const [status,code,text] of cases){
      const error=await refuse(status,{code,error:'СЕКРЕТ'})
      assert.equal(error.message,text);assert.equal(error.code,code);assert.equal(error.status,status)
      assert.equal(error.details,null)
      // Постоянный отказ или повтор позже — не «интеграция отключена»: экран не выключается целиком.
      assert.equal(error.unavailable,false,code)
    }
    // Лишние details у кодов без разбора не меняют текст.
    assert.equal((await refuse(503,{code:'book_not_in_api',details:{retryAfter:30}})).message,'EstiMat пока не отдаёт книгу ВОР — выпуск недоступен')
  })
  it('estimat_unavailable: срок из details.retryAfter (1…120 с), иначе прежний текст; интеграция остаётся «недоступной»',async()=>{
    const error=await refuse(503,{code:'estimat_unavailable',details:{retryAfter:30}})
    assert.equal(error.message,'EstiMat временно недоступен — повторите через 30 с')
    assert.equal(error.unavailable,true);assert.deepEqual(error.details,{retryAfter:30})
    assert.equal((await refuse(503,{code:'estimat_unavailable',details:{retryAfter:1}})).message,'EstiMat временно недоступен — повторите через 1 с')
    assert.equal((await refuse(503,{code:'estimat_unavailable',details:{retryAfter:120}})).message,'EstiMat временно недоступен — повторите через 120 с')
    for(const details of [undefined,null,{},{retryAfter:0},{retryAfter:-5},{retryAfter:121},{retryAfter:2.5},{retryAfter:'30'},{retryAfter:null}]){
      assert.equal((await refuse(503,{code:'estimat_unavailable',details})).message,'EstiMat временно недоступен',JSON.stringify(details))
    }
  })
  it('код «constructor» и подобные не берут текст из прототипа',async()=>{
    for(const code of ['constructor','toString','hasOwnProperty','__proto__']){
      const error=await refuse(500,{code})
      assert.equal(error.message,'Не удалось выполнить операцию EstiMat',code)
    }
  })
})
describe('Модель живого слота',()=>{
  const token='sha256:'+'2'.repeat(64),priorToken='sha256:'+'1'.repeat(64),checked=Date.now()
  const release={releaseId:'latest',seq:2,publicationChecked:true,publicationError:null,empty:false,publishedAt:'old'}
  const link={linkId:'l',tenderId:'t',objectId:'o',current:true,state:'active',fresh:true,actuality:'changed',source:{status:'ok',hasPayload:true,contentToken:token,okAt:new Date(checked).toISOString(),intervalMultiplier:1},releasedToken:priorToken,lastReleaseId:'latest',releases:[{releaseId:'higher',seq:99},release]}
  const slot={slotId:id,name:'Корпус',estimateName:'А',targetVersion:'3',currentPublication:{publicationId:'pub',releaseId:'other',s3DocumentId:'doc',publishedAt:'now'},links:[link]}
  const summary={tenderId:'t',objectId:'o',intervalSec:300,enabled:true,canEdit:true,releaseBook:'available',publicationReady:true,publicationEnabled:true,publicationStorageReady:true,canPublish:true,canLoad:true,readOnly:false,status:'Подготовка ВОР',binding:{liveEnabled:true},slots:[slot]}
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
  it('releaseBook: «Сформировать выпуск» только при available; причина — отдельной подписью, поля нет — как «не проверено»',()=>{
    const get=(over={},summaryOver={})=>liveActions({summary:{...summary,...summaryOver},slot,link,detail,canEdit:true,...over})
    assert.equal(releaseBookReady(summary),true);assert.equal(releaseBookReason(summary),null)
    assert.equal(get().release,true);assert.equal(get().releaseBookNote,null)
    const notInApi='EstiMat пока не отдаёт книгу ВОР',unknown='Не удалось проверить, отдаёт ли EstiMat книгу ВОР'
    for(const [releaseBook,text] of [['not_in_api',notInApi],['unknown',unknown],['что-то новое',unknown],[null,unknown],[undefined,unknown],['',unknown]]){
      const result=get({},{releaseBook})
      assert.equal(result.release,false,String(releaseBook));assert.equal(result.releaseBookNote,text,String(releaseBook))
      assert.equal(releaseBookReady({...summary,releaseBook}),false);assert.equal(releaseBookReason({...summary,releaseBook}),text)
      // Книга не влияет на остальные действия: принятие, публикация и загрузка готового выпуска работают.
      assert.equal(result.acknowledge,true);assert.equal(result.publish,true);assert.equal(result.load,true)
    }
    const old=(({releaseBook,...rest})=>rest)(summary)
    assert.equal(get({},{releaseBook:undefined}).release,false)
    assert.equal(liveActions({summary:old,slot,link,detail,canEdit:true}).releaseBookNote,unknown)
    assert.equal(releaseBookReason(null),unknown)
    // Подпись причины — только когда выпуск остановила именно книга: нет прав, устаревшая деталь, замороженная связь — подписи нет.
    const blocked={releaseBook:'not_in_api'}
    assert.equal(get({canEdit:false},blocked).releaseBookNote,null)
    assert.equal(get({link:{...link,fresh:false}},blocked).releaseBookNote,null)
    assert.equal(get({link:{...link,state:'frozen',current:false}},blocked).releaseBookNote,null)
    assert.equal(get({},{...blocked,readOnly:true}).releaseBookNote,null)
    assert.equal(get({},{...blocked,enabled:false}).releaseBookNote,null)
  })
  it('последний выпуск прежнего образца при доступной книге EstiMat — подпись «сформируйте новый выпуск»; иначе подписи нет',()=>{
    const get=(over={},summaryOver={})=>liveActions({summary:{...summary,...summaryOver},slot,link,detail,canEdit:true,...over})
    const text='Выпуск №2 — книга ОСП прежнего образца. Сформируйте новый выпуск и опубликуйте его, чтобы участники получили книгу EstiMat.'
    assert.equal(get().legacyReleaseNote,text,'выпуск без generatorVersion — машинная книга ОСП')
    const withVersion=generatorVersion=>get({link:{...link,releases:[{releaseId:'higher',seq:99},{...release,generatorVersion}]}}).legacyReleaseNote
    assert.equal(withVersion('estimat-vor-1'),text)
    assert.equal(withVersion(ESTIMAT_BOOK_GENERATOR_VERSION),null,'книга EstiMat — подписи нет')
    // Книга недоступна — выпуск и так закрыт, подпись причины своя; нет выпуска, нет прав, устаревшая деталь — подписи нет.
    assert.equal(get({},{releaseBook:'not_in_api'}).legacyReleaseNote,null)
    assert.equal(get({link:{...link,lastReleaseId:null}}).legacyReleaseNote,null)
    assert.equal(get({canEdit:false}).legacyReleaseNote,null)
    assert.equal(get({link:{...link,fresh:false}}).legacyReleaseNote,null)
    assert.equal(get({link:{...link,state:'frozen',current:false}}).legacyReleaseNote,null)
  })
  it('версия выпуска «estimat-book-1»: подпись «Книга EstiMat» и подсказка о шапке; у прежних выпусков подписи нет',()=>{
    assert.equal(ESTIMAT_BOOK_GENERATOR_VERSION,'estimat-book-1')
    assert.equal(isEstimatBookRelease({generatorVersion:'estimat-book-1'}),true)
    assert.equal(releaseOriginLabel({generatorVersion:'estimat-book-1'}),'Книга EstiMat')
    assert.equal(releaseHeaderHint({generatorVersion:'estimat-book-1'},'21.12.2026'),'Шапка книги (объект, адрес, шифры) — на 21.12.2026')
    assert.equal(releaseHeaderHint({generatorVersion:'estimat-book-1'},''),null)
    for(const old of [{generatorVersion:'estimat-vor-1'},{generatorVersion:'ESTIMAT-BOOK-1'},{generatorVersion:'estimat-book-2'},{generatorVersion:null},{},null,undefined]){
      assert.equal(isEstimatBookRelease(old),false);assert.equal(releaseOriginLabel(old),null);assert.equal(releaseHeaderHint(old,'21.12.2026'),null)
    }
  })
  describe('предупреждение о единицах',()=>{
    const work=(description,unit,materials=[])=>({description,unit,materials})
    const mat=(description,unit)=>({description,unit})
    it('ключ наименования: trim, схлопнутые пробелы и NBSP, нижний регистр; «ё» не сводится к «е»',()=>{
      assert.equal(estimatNameKey('  Штукатурка \u00a0  стен\t'),'штукатурка стен')
      assert.equal(estimatNameKey('ШТУКАТУРКА стен'),estimatNameKey('штукатурка\u00a0стен'))
      assert.notEqual(estimatNameKey('Ёлка'),estimatNameKey('Елка'))
      assert.equal(estimatNameKey(null),'');assert.equal(estimatNameKey(undefined),'');assert.equal(estimatNameKey('  \u00a0 '),'')
    })
    it('нет разных единиц — предупреждения нет; нет состава — тоже',()=>{
      assert.equal(estimatUnitWarning({rows:[work('Окраска','м2',[mat('Краска','л')]),work('Штукатурка','м2')]}),null)
      for(const empty of [null,undefined,{},{rows:null},{rows:[]},{rows:[{}]}])assert.equal(estimatUnitWarning(empty),null)
      // Те же единицы в другом написании и регистре — одна единица.
      assert.equal(estimatUnitWarning({rows:[work('Окраска','м2'),work('окраска','  М2 '),work('ОКРАСКА','м2')]}),null)
      assert.equal(estimatUnitWarning({rows:[work('Окраска','м²'),work('Окраска','м2')]}),null)
    })
    it('работы и материалы — раздельно: одинаковое наименование работы и материала не конфликт',()=>{
      const content={rows:[work('Грунтовка','м2',[mat('Грунтовка','л')]),work('Окраска','м2',[mat('Краска','л')])]}
      assert.equal(estimatUnitWarning(content),null)
      assert.deepEqual(estimatUnitConflicts({rows:[work('Окраска','м2',[mat('Краска','л'),mat('краска','кг')])]}).map(c=>[c.kind,c.name,c.units]),[['material','Краска',['л','кг']]])
    })
    it('ключ по EstiMat: регистр, пробелы и NBSP сводят написания; «ё» и «е» — разные наименования',()=>{
      const same=estimatUnitConflicts({rows:[work('Штукатурка стен','м2'),work('  штукатурка\u00a0\u00a0СТЕН','м3')]})
      assert.deepEqual(same,[{kind:'work',name:'Штукатурка стен',units:['м2','м3']}])
      assert.deepEqual(estimatUnitConflicts({rows:[work('Ёлка','шт'),work('Елка','м')]}),[])
    })
    it('текст: число наименований, примеры «наименование (ед1, ед2)», склонение; пустые наименования пропускаются',()=>{
      assert.equal(estimatUnitWarning({rows:[work('Окраска','м2'),work('Окраска','м3')]}),
        'В книге EstiMat 1 наименование с разными единицами — справочник книги оставит одну, первую по порядку листа «КП»: Окраска (м2, м3)')
      assert.equal(estimatUnitWarning({rows:[work('А','м'),work('А','кг'),work('Б','м',[mat('В','л')]),work('Б','шт',[mat('в','кг'),mat('в','л')])]}),
        'В книге EstiMat 3 наименования с разными единицами — справочник книги оставит одну, первую по порядку листа «КП»: А (м, кг); Б (м, шт); В (л, кг)')
      // Пустое наименование (в т.ч. из пробелов и NBSP) в справочник книги не попадает; пустая единица — отдельное значение.
      assert.equal(estimatUnitWarning({rows:[work('','м'),work('  ','кг'),work('\u00a0','шт'),work(null,'л'),work(undefined,'м2')]}),null)
      assert.equal(estimatUnitWarning({rows:[work('Бетон','м3'),work('Бетон','')]}),
        'В книге EstiMat 1 наименование с разными единицами — справочник книги оставит одну, первую по порядку листа «КП»: Бетон (м3, без ед.)')
      assert.equal(estimatUnitWarning({rows:[work('Бетон',null),work('Бетон',undefined),work('Бетон','  ')]}),null)
    })
    it('до 5 примеров, остальное — «и ещё M»; порядок — по первому появлению, сначала работы, затем материалы',()=>{
      const rows=[]
      for(const n of [1,2,3,4,5,6,7])rows.push(work(`Работа ${n}`,'м'),work(`Работа ${n}`,'кг'))
      const text=estimatUnitWarning({rows})
      assert.equal(text,'В книге EstiMat 7 наименований с разными единицами — справочник книги оставит одну, первую по порядку листа «КП»: Работа 1 (м, кг); Работа 2 (м, кг); Работа 3 (м, кг); Работа 4 (м, кг); Работа 5 (м, кг); и ещё 2')
      assert.doesNotMatch(text,/Работа 6|Работа 7/)
      const exactlyFive=estimatUnitWarning({rows:rows.slice(0,10)})
      assert.equal((exactlyFive.match(/\(м, кг\)/g)||[]).length,5);assert.doesNotMatch(exactlyFive,/и ещё/)
      const mixed=estimatUnitWarning({rows:[work('Окраска','м2',[mat('Краска','л'),mat('Краска','кг')]),work('Окраска','м3')]})
      assert.equal(mixed,'В книге EstiMat 2 наименования с разными единицами — справочник книги оставит одну, первую по порядку листа «КП»: Окраска (м2, м3); Краска (л, кг)')
      const eleven=[];for(let n=1;n<=11;n++)eleven.push(work(`Р${n}`,'м'),work(`Р${n}`,'кг'))
      assert.match(estimatUnitWarning({rows:eleven}),/^В книге EstiMat 11 наименований с разными единицами .*; и ещё 6$/)
    })
  })
})
