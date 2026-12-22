// Синтетический сервер живых ВОР для настоящих экранов в Vite-стенде.
// Без параметра liveVor — прежний портал (маршрутов нет).
import { createEstimatClient } from '../../../src/api/estimatClient'
import { buildEstimatBasis, compareEstimatContent, projectEstimatBasis } from '../../../src/utils/estimatLiveDiff'
import regular from '../../../integration/osp-tender/samples/content-200-regular.json'

const params=new URLSearchParams(location.search)
const enabled=params.has('liveVor')
const uuid=n=>`11111111-1111-4111-8111-${String(n).padStart(12,'0')}`
const now=new Date().toISOString() // Реальный возраст кэша относительно часов страницы
const tok=n=>'sha256:'+String(n).repeat(64)
const original=structuredClone(regular.response.body.data)
const changed=structuredClone(original)
changed.contentToken=tok(2)
changed.priceToken=tok(3)
changed.rows[0].quantity=12.5
changed.rows[0].description='Живая штукатурка'
changed.rows[0].materials[0].quantity=3.25
changed.rows[0].materials.pop()
changed.removed=[{itemId:changed.rows[1].id,mark:'dropped',description:changed.rows[1].description}]
changed.rows.pop()
const added={...structuredClone(original.rows[1]),id:uuid(50),description:'Добавленная работа',quantity:7,materials:[]}
// unitConflict=1 — наименование в двух единицах (другое написание, другие пробелы и регистр): карточка предупреждает о справочнике книги.
if(params.has('unitConflict')){added.description='ЖИВАЯ  штукатурка';added.unit='м3'}
changed.rows.push(added)
const slotId=uuid(1),linkId=uuid(2),releaseId=uuid(3),oldVersion=uuid(4)
const slot2=uuid(5),link2=uuid(6),frozenSlot=uuid(7),frozenLink=uuid(8)
const binding={projectId:original.projectId,liveEnabled:true}
// generator=estimat-book-1 — выпуски книги EstiMat (подпись и подсказка в истории); без параметра — прежняя машинная книга.
const generatorVersion=params.get('generator')||'estimat-vor-1'
const release=(id,seq,token,over={})=>({releaseId:id,seq,contentToken:token,generatorVersion,fileSize:1000,createdAt:now,
  createdByName:'Сотрудник',publishedAt:null,publishedBy:null,s3DocumentId:null,publicationChecked:true,publicationError:null,empty:false,...over})
const firstRelease=release(releaseId,1,original.contentToken,{publishedAt:now,s3DocumentId:uuid(99)})
const source=(data,over={})=>({status:'ok',errorCode:null,checkedAt:now,okAt:now,contentToken:data.contentToken,hashSchemaVersion:4,
  name:data.name,hasPayload:true,archived:false,deletionMarked:false,intervalMultiplier:1,...over})
const link=(id,slot,data,over={})=>({linkId:id,slotId:slot,tenderId:'tender-1',objectId:'obj-1',projectId:data.projectId,estimateId:data.estimateId,
  sourceVorId:data.vorId,sourceVorNo:data.vorNo,sourceName:data.name,state:'active',current:true,linkedAt:now,linkedByName:'EstiMat',
  source:source(data),acknowledgedToken:original.contentToken,acknowledgedAt:now,acknowledgedByName:'Инженер',releasedToken:null,
  lastReleaseId:null,priceChanged:true,releases:[],actuality:'not_released',fresh:true,...over})
const data2={...structuredClone(changed),vorId:uuid(70),name:'Отдельный источник',contentToken:tok(4)}
const summary={enabled:true,disabledReason:null,readOnly:false,intervalSec:300,tenderId:'tender-1',objectId:'obj-1',status:'Идет тендерная процедура',
  deletedAt:null,canEdit:true,publicationReady:true,publicationEnabled:true,publicationStorageReady:true,releaseBook:'available',canPublish:true,canLoad:true,binding,slots:[
    {slotId,name:'Корпус 1',estimateName:'Корпус 1',versionGroupId:slotId,targetVersion:'2',archivedAt:null,currentPublication:{publicationId:uuid(100),releaseId,s3DocumentId:uuid(99),publishedAt:now},
      links:[link(linkId,slotId,changed,{actuality:'changed',releasedToken:original.contentToken,lastReleaseId:releaseId,releases:[firstRelease]})]},
    {slotId:slot2,name:'Новая живая ВОР',estimateName:null,versionGroupId:null,targetVersion:'1',archivedAt:null,currentPublication:null,links:[link(link2,slot2,data2)]},
    {slotId:frozenSlot,name:'Архивная ВОР',estimateName:null,versionGroupId:null,targetVersion:'1',archivedAt:null,currentPublication:null,
      links:[link(frozenLink,frozenSlot,original,{state:'frozen',current:false,source:null,actuality:'unknown',fresh:false,priceChanged:false,releasedToken:original.contentToken,
        lastReleaseId:uuid(71),releases:[release(uuid(71),1,original.contentToken)]})]},
  ]}
const currentData=new Map([[linkId,changed],[link2,data2],[frozenLink,original]])
const ack=new Map([[linkId,buildEstimatBasis(original)],[link2,buildEstimatBasis(data2)],[frozenLink,buildEstimatBasis(original)]])
const releaseBases=new Map([[linkId,buildEstimatBasis(original)],[frozenLink,buildEstimatBasis(original)]])
const adminStatus={enabled:true,schemaReady:true,liveEnabled:true,liveVor:'available',disabledReason:null,connection:{apiVersion:'1.32.0',contractSha256:'a'.repeat(64)},
  objects:[{objectId:'obj-1',objectName:'Объект А'},{objectId:'obj-2',objectName:'Объект Б'}],
  bindings:[{objectId:'obj-1',projectId:original.projectId,projectCode:'П-1',projectName:'Проект А',liveEnabled:true}]}
const projects=[{id:original.projectId,code:'П-1',name:'Проект А',boundObjectId:'obj-1',boundObjectName:'Объект А'},
  {id:uuid(80),code:'П-2',name:'Свободный проект',boundObjectId:null},{id:uuid(81),code:'П-3',name:'Занятой проект',boundObjectId:'obj-2',boundObjectName:'Объект Б'}]
const state={summary,adminStatus,projects,calls:[],slotId,linkId,slot2,link2,frozenSlot,frozenLink,releaseId,oldVersion,
  nextRelease:{},fail:null,delay:null}
// releaseBook=not_in_api|unknown — сводка сообщает, что книги ВОР в EstiMat нет или это не проверено: «Сформировать выпуск» и
// «Сформировать все» неактивны. Режим publicationMode=old (старый сервер) убирает поле целиком.
const releaseBookParam=params.get('releaseBook')
if(releaseBookParam)summary.releaseBook=releaseBookParam
// Раздельная готовность локального контура не зависит от ключа EstiMat.
const publicationMode=params.get('publicationMode')
if(publicationMode){
  summary.slots[0].currentPublication=null
  if(publicationMode==='key-off')Object.assign(summary,{enabled:false,disabledReason:'estimat_unavailable',canEdit:false})
  if(publicationMode==='schema-off')Object.assign(summary,{publicationReady:false,publicationEnabled:false,canPublish:false,canLoad:false})
  if(publicationMode==='storage-off')Object.assign(summary,{publicationStorageReady:false,canPublish:false})
  if(publicationMode==='readonly')Object.assign(summary,{readOnly:true,publicationEnabled:false,canPublish:false,canLoad:false})
  if(publicationMode==='old')for(const key of ['publicationReady','publicationEnabled','publicationStorageReady','releaseBook','canPublish','canLoad'])delete summary[key]
}
const detailStatus=Number(params.get('detailStatus'))
if(detailStatus)state.fail=c=>/\/links\/[^/]+\/live$/.test(c.path)?{status:detailStatus,code:detailStatus===503?'estimat_unavailable':detailStatus===404?'not_found':'forbidden'}:null
// liveHold=1 — ответ сводки тендера (/tenders/tender-1/live) ждёт window.__liveHoldRelease(): сводка ещё читается;
// liveFail=unavailable — сводка отвечает 503 estimat_unavailable (прочитать не удалось), liveFail=disabled — 404 integration_disabled (интеграции нет).
const SUMMARY_PATH='/api/estimat/tenders/tender-1/live'
if(params.get('liveHold')==='1'){let release;const gate=new Promise(r=>{release=r});window.__liveHoldRelease=()=>release();state.delay=c=>c.path===SUMMARY_PATH?gate:null}
const liveFail=params.get('liveFail')
if(liveFail){const prev=state.fail,failure=liveFail==='disabled'?{status:404,code:'integration_disabled'}:{status:503,code:'estimat_unavailable'};state.fail=c=>c.path===SUMMARY_PATH?failure:prev?.(c)}
window.__estimatState=state
let seeded=false, seq=200
export function seedVersions(){
  if(seeded||!enabled||!window.__fakeDb)return
  seeded=true
  const db=window.__fakeDb
  const p=summary.slots[0].currentPublication
  if(p)db.s3_documents.push({id:p.s3DocumentId,owner_type:'tender',owner_id:'tender-1',doc_category:'vor_statement',file_name:'ВОР выпуск №1.xlsx',s3_key:'fixture/first.xlsx',version_group_id:slotId,created_at:now,size_bytes:1000})
  window.__fakeTouch('s3_documents')
  const rows=db.tender_estimate_items.filter(r=>r.tender_id==='tender-1')
  const names=[...new Set(rows.map(r=>r.estimate_name))]
  db.tender_estimate_versions=names.map((name,i)=>{
    const version=name==='Корпус 1'?oldVersion:uuid(300+i)
    const group=rows.filter(r=>r.estimate_name===name)
    for(const r of group){r.version_id=version;r.superseded_at=null}
    return{id:version,tender_id:'tender-1',estimate_name:name,seq:1,created_at:now,superseded_at:null,rows_count:group.length}
  })
  window.__fakeRpc.tender_estimate_replace=args=>{
    const v=db.tender_estimate_versions.find(x=>x.tender_id===args.p_tender&&x.estimate_name===args.p_estimate_name&&x.superseded_at==null)
    if((v?.id||null)!==args.p_expected_version)return {data:null,error:{code:'40001',hint:'expected_version',message:'tender_estimate_stale'}}
    if(v){v.superseded_at=now;for(const r of db.tender_estimate_items.filter(r=>r.version_id===v.id))r.superseded_at=now}
    const versionId=args.p_rows.length?uuid(seq++):null
    if(versionId){db.tender_estimate_versions.push({id:versionId,tender_id:args.p_tender,estimate_name:args.p_estimate_name,seq:(v?.seq||0)+1,created_at:now,superseded_at:null,rows_count:args.p_rows.length});db.tender_estimate_items.push(...args.p_rows.map((r,i)=>({...r,id:uuid(seq++),tender_id:args.p_tender,estimate_name:args.p_estimate_name,version_id:versionId,superseded_at:null,row_number:i+1})))}
    window.__fakeTouch('tender_estimate_items');window.__fakeTouch('tender_estimate_versions')
    ;(state.manualCalls ||= []).push(args)
    return {data:{version_id:versionId,rows:args.p_rows.length,seq:(v?.seq||0)+1,previous_kept:!!v,previous_seq:v?.seq||null,kp_counterparties:1},error:null}
  }
}
const releaseRequests=new Map()
const snapshotByRelease=new Map([[releaseId,buildEstimatBasis(original)]])
const knownContents=new Map([...currentData].map(([id,d])=>[id,new Map([[d.contentToken,structuredClone(d)]])]))
state.setContent=(id,n)=>{
  const known=knownContents.get(id),token=tok(n)
  let d=known.get(token)
  if(!d){d=structuredClone(currentData.get(id));d.contentToken=token;if(d.rows.length)d.rows[0].quantity=n;known.set(token,d)}
  currentData.set(id,structuredClone(d));const {link}=lookup(id);link.source.contentToken=d.contentToken;link.actuality=link.releasedToken===d.contentToken?'actual':'changed'
}

const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}})
const err=(status,code)=>json({code,error:'Синтетический отказ'},status)
const lookup=id=>{for(const slot of summary.slots){const link=slot.links.find(l=>l.linkId===id);if(link)return {slot,link}}return {}}
const lookupRelease=id=>{for(const slot of summary.slots)for(const link of slot.links){const release=link.releases.find(r=>r.releaseId===id);if(release)return {slot,link,release}}return {}}
const bump=slot=>{slot.targetVersion=String(Number(slot.targetVersion)+1)}
state.externalPointer=(id,releaseId)=>{
  const {slot,link}=lookup(id),r=link.releases.find(x=>x.releaseId===releaseId)
  if(!r)throw new Error('Нет синтетического выпуска')
  link.lastReleaseId=r.releaseId;link.releasedToken=r.contentToken
  link.actuality=link.source?.contentToken===r.contentToken?'actual':'changed'
  releaseBases.set(id,snapshotByRelease.get(releaseId));bump(slot)
}
state.replaceLink=id=>{
  const {slot,link:old}=lookup(id)
  old.state='ended';old.current=false;old.source=null;old.fresh=false;old.endReason='replaced'
  const d={...structuredClone(data2),name:'Новый источник замены'},newId=uuid(seq++),r=release(uuid(seq++),1,d.contentToken)
  const next=link(newId,slot.slotId,d,{actuality:'actual',releasedToken:d.contentToken,lastReleaseId:r.releaseId,releases:[r]})
  currentData.set(newId,d);ack.set(newId,buildEstimatBasis(d));releaseBases.set(newId,buildEstimatBasis(d));snapshotByRelease.set(r.releaseId,buildEstimatBasis(d))
  knownContents.set(newId,new Map([[d.contentToken,structuredClone(d)]]))
  slot.links.unshift(next);slot.currentPublication=null;bump(slot)
  return newId
}
// Опциональный снимок поддельного сервера для реального F5 в регрессии.
// В обычных тестах перезагрузка по-прежнему создаёт исходную фикстуру.
const persistenceKey='fake-estimat-persist'
state.persistForReload=()=>sessionStorage.setItem(persistenceKey,JSON.stringify({summary,seq,currentData:[...currentData],ack:[...ack],releaseBases:[...releaseBases],releaseRequests:[...releaseRequests],snapshotByRelease:[...snapshotByRelease],knownContents:[...knownContents].map(([id,m])=>[id,[...m]])}))
if(params.has('persistEstimat')){
  const saved=JSON.parse(sessionStorage.getItem(persistenceKey)||'null')
  if(saved){
    Object.assign(summary,saved.summary);seq=saved.seq
    for(const [map,entries] of [[currentData,saved.currentData],[ack,saved.ack],[releaseBases,saved.releaseBases],[releaseRequests,saved.releaseRequests],[snapshotByRelease,saved.snapshotByRelease]]){map.clear();for(const [k,v] of entries)map.set(k,v)}
    knownContents.clear();for(const [id,entries] of saved.knownContents)knownContents.set(id,new Map(entries))
  }
}
const safePrices=data=>({works:data.rows.map(r=>({itemId:r.id,unitPrice:98765.43,total:123456.78})),
  materials:data.rows.flatMap(r=>r.materials.map(m=>({itemId:r.id,materialId:m.id,unitPrice:98765.43,total:123456.78})))})
const context=()=>({enabled:summary.enabled,disabledReason:summary.disabledReason,readOnly:summary.readOnly,intervalSec:summary.intervalSec,tenderId:summary.tenderId,
  objectId:summary.objectId,status:summary.status,deletedAt:summary.deletedAt,canEdit:summary.canEdit,binding:summary.binding,publicationReady:summary.publicationReady,publicationEnabled:summary.publicationEnabled,publicationStorageReady:summary.publicationStorageReady,releaseBook:summary.releaseBook,canPublish:summary.canPublish,canLoad:summary.canLoad})
async function fakeFetch(url,init={}){
  const path=new URL(url,location.origin)
  const call={path:path.pathname,query:Object.fromEntries(path.searchParams),method:init.method||'GET',body:init.body?JSON.parse(init.body):null,idempotencyKey:init.headers?.['Idempotency-Key']}
  state.calls.push(call)
  if(!enabled)return new Response('not found',{status:404})
  seedVersions()
  if(state.delay){const delay=state.delay(call);if(delay)await delay}
  if(state.fail){const failure=state.fail(call);if(failure)return err(failure.status||503,failure.code||'estimat_unavailable')}
  if(path.pathname==='/api/estimat/tenders/tender-1/live')return json(summary)
  if(path.pathname.endsWith('/live/refresh'))return json({refreshedCount:state.refreshCount??1})
  if(path.pathname==='/api/estimat/status')return json(adminStatus)
  if(path.pathname==='/api/estimat/admin/projects'){
    const objectId=path.searchParams.get('objectId'),q=(path.searchParams.get('q')||'').toLowerCase()
    return json({object:adminStatus.objects.find(o=>o.objectId===objectId),projects:projects.filter(p=>(p.code+' '+p.name).toLowerCase().includes(q))})
  }
  if(path.pathname.startsWith('/api/estimat/admin/bindings/')){
    const [objectId,sub]=path.pathname.slice('/api/estimat/admin/bindings/'.length).split('/')
    let b=adminStatus.bindings.find(x=>x.objectId===objectId)
    if(sub==='live'){b.liveEnabled=call.body.liveEnabled;return json({binding:b})}
    if(call.method==='DELETE'){adminStatus.bindings=adminStatus.bindings.filter(x=>x.objectId!==objectId);return json({deleted:true})}
    const p=projects.find(x=>x.id===call.body.projectId)
    adminStatus.bindings=adminStatus.bindings.filter(x=>x.objectId!==objectId)
    b={objectId,projectId:p.id,projectCode:p.code,projectName:p.name,liveEnabled:false};adminStatus.bindings.push(b);return json({binding:b})
  }
  if(path.pathname==='/api/estimat/notifications')return json({items:[{linkId,slotId,tenderId:'tender-1',objectId:'obj-1',objectName:'Объект А',tenderNumber:1,slotName:'Корпус 1',contentToken:changed.contentToken,checkedAt:now}],nextCursor:null})
  const lm=/^\/api\/estimat\/links\/([^/]+)\/(.+)$/.exec(path.pathname)
  if(lm){
    const {slot,link}=lookup(lm[1]);if(!link)return err(404,'not_found')
    const data=currentData.get(link.linkId),baseline=path.searchParams.get('baseline')||'ack',basis=(baseline==='release'?releaseBases:ack).get(link.linkId)||ack.get(link.linkId)
    if(lm[2]==='live'){
      const diff=link.current?compareEstimatContent(data,basis):null
      const detail={...context(),tender:context(),slot,link,baseline,basis:projectEstimatBasis(basis),content:diff?.content||null,diff:diff?.diff||null,...(link.current?{prices:safePrices(data)}:{})}
      return json(state.transformDetail?state.transformDetail(structuredClone(detail)):detail)
    }
    if(lm[2]==='acknowledge'){
      if(call.body.expectedContentToken!==data.contentToken)return err(409,'conflict')
      ack.set(link.linkId,buildEstimatBasis(data));link.acknowledgedToken=data.contentToken;link.acknowledgedAt=now;bump(slot);return json({acknowledged:true})
    }
    if(lm[2]==='releases'){
      // Replay подтверждённой попытки возвращает прежний ответ и НЕ меняет указатель.
      if(releaseRequests.has(call.idempotencyKey))return json(releaseRequests.get(call.idempotencyKey),200)
      if(call.body.expectedContentToken!==data.contentToken)return err(409,'conflict')
      // Как сервер: готовый выпуск того же состава переиспользуется только в формате книги EstiMat; прежний (машинная книга) —
      // новый выпуск. Новые выпуски — всегда книга EstiMat (generator задаёт лишь исходные выпуски подделки).
      let r=link.releases.find(x=>x.contentToken===data.contentToken&&x.generatorVersion==='estimat-book-1')
      if(!r){r=release(uuid(seq++),Math.max(0,...link.releases.map(r=>r.seq))+1,data.contentToken,{generatorVersion:'estimat-book-1',...state.nextRelease});state.nextRelease={};link.releases.unshift(r);snapshotByRelease.set(r.releaseId,buildEstimatBasis(data))}
      link.lastReleaseId=r.releaseId;link.releasedToken=data.contentToken;link.acknowledgedToken=data.contentToken;link.actuality='actual'
      releaseBases.set(link.linkId,snapshotByRelease.get(r.releaseId)||buildEstimatBasis(data));ack.set(link.linkId,buildEstimatBasis(data));bump(slot)
      releaseRequests.set(call.idempotencyKey,structuredClone(r))
      state.afterRelease?.({slot,link,release:r})
      if(state.loseNextRelease){state.loseNextRelease=false;throw new TypeError('Потерян ответ')}
      return json(r,201)
    }
    if(lm[2]==='unlink'){
      link.state='ended';link.current=false;link.source=null;link.fresh=false;link.endReason='unlinked';bump(slot);return json({unlinked:true})
    }
  }
  const rm=/^\/api\/estimat\/releases\/([^/]+)\/(.+)$/.exec(path.pathname)
  if(rm){
    const {slot,release:r}=lookupRelease(rm[1]);if(!r)return err(404,'not_found')
    if(rm[2]==='download')return json({presigned_url:'data:application/octet-stream;base64,UEsDBA==',expires_in:30,file_name:'Выпуск.xlsx'})
    if(rm[2]==='publish'){
      if(call.body.expectedTargetVersion!==slot.targetVersion)return err(409,'conflict')
      const commit=()=>{
        const docId=uuid(seq++);r.publishedAt=r.publishedAt||now;r.s3DocumentId=r.s3DocumentId||docId
        slot.currentPublication={publicationId:uuid(seq++),releaseId:r.releaseId,s3DocumentId:docId,publishedAt:now}
        slot.versionGroupId ||= slot.slotId
        window.__fakeDb.s3_documents.push({id:docId,owner_type:'tender',owner_id:'tender-1',doc_category:'vor_statement',file_name:`ВОР выпуск №${r.seq}.xlsx`,s3_key:`fixture/${docId}.xlsx`,version_group_id:slot.versionGroupId,created_at:new Date(Date.parse(now)+seq*1000).toISOString(),size_bytes:1000})
        window.__fakeTouch('s3_documents');bump(slot)
        state.afterPublish?.()
      }
      if(state.deferNextPublish){state.deferNextPublish=false;state.commitDeferredPublish=commit;throw new TypeError('Потерян ответ до COMMIT')}
      commit()
      if(state.loseNextPublish){state.loseNextPublish=false;throw new TypeError('Потерян ответ')}
      return json({...slot.currentPublication,targetVorId:slot.slotId,targetVersion:slot.targetVersion,already:false})
    }
    if(rm[2]==='load-estimate'){
      const name=slot.estimateName||call.body.estimateName
      const db=window.__fakeDb,found=db.tender_estimate_versions.find(v=>v.estimate_name===name&&v.superseded_at==null)
      if((found?.id||null)!==call.body.expectedEstimateVersion||slot.targetVersion!==call.body.expectedTargetVersion)return err(409,'conflict')
      if(found)found.superseded_at=now
      for(const row of db.tender_estimate_items.filter(x=>x.estimate_name===name&&x.superseded_at==null))row.superseded_at=now
      const versionId=uuid(seq++),data=snapshotByRelease.get(r.releaseId),rows=r.empty?[]:data.rows.map((x,i)=>({id:uuid(seq++),tender_id:'tender-1',estimate_name:name,version_id:versionId,superseded_at:null,row_number:i+1,code:'Р',cost_name:x.description,unit:x.unit,work_volume:x.quantity,is_section:false}))
      db.tender_estimate_items.push(...rows);db.tender_estimate_versions.push({id:versionId,tender_id:'tender-1',estimate_name:name,seq:(found?.seq||0)+1,created_at:now,superseded_at:null,rows_count:rows.length})
      window.__fakeTouch('tender_estimate_items');window.__fakeTouch('tender_estimate_versions');slot.estimateName=name;bump(slot);return json({versionId})
    }
  }
  return err(404,'not_found')
}
export const estimat=createEstimatClient({fetchImpl:fakeFetch})
