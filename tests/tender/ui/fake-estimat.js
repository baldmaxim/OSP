// Синтетический сервер живых ВОР для настоящих экранов в Vite-стенде.
// Без параметра liveVor — прежний портал (маршрутов нет).
import { createEstimatClient } from '../../../src/api/estimatClient'
import { buildEstimatBasis, compareEstimatContent, projectEstimatBasis } from '../../../src/utils/estimatLiveDiff'
import regular from '../../../integration/osp-tender/samples/content-200-regular.json'

const params=new URLSearchParams(location.search)
const enabled=params.has('liveVor')
const uuid=n=>`11111111-1111-4111-8111-${String(n).padStart(12,'0')}`
const now='2026-12-11T10:00:00.000Z'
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
changed.rows.push(added)
const slotId=uuid(1),linkId=uuid(2),releaseId=uuid(3),oldVersion=uuid(4)
const slot2=uuid(5),link2=uuid(6),frozenSlot=uuid(7),frozenLink=uuid(8)
const binding={projectId:original.projectId,liveEnabled:true}
const release=(id,seq,token,over={})=>({releaseId:id,seq,contentToken:token,generatorVersion:'estimat-vor-1',fileSize:1000,createdAt:now,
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
  deletedAt:null,canEdit:true,binding,slots:[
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
window.__estimatState=state
let seeded=false, seq=200
function seedVersions(){
  if(seeded||!enabled||!window.__fakeDb)return
  seeded=true
  const db=window.__fakeDb
  const rows=db.tender_estimate_items.filter(r=>r.tender_id==='tender-1'&&r.estimate_name==='Корпус 1')
  for(const r of rows){r.version_id=oldVersion;r.superseded_at=null}
  db.tender_estimate_versions=[{id:oldVersion,tender_id:'tender-1',estimate_name:'Корпус 1',seq:1,created_at:now,superseded_at:null,rows_count:rows.length}]
}
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}})
const err=(status,code)=>json({code,error:'Синтетический отказ'},status)
const lookup=id=>{for(const slot of summary.slots){const link=slot.links.find(l=>l.linkId===id);if(link)return {slot,link}}return {}}
const lookupRelease=id=>{for(const slot of summary.slots)for(const link of slot.links){const release=link.releases.find(r=>r.releaseId===id);if(release)return {slot,link,release}}return {}}
const bump=slot=>{slot.targetVersion=String(Number(slot.targetVersion)+1)}
const safePrices=data=>({works:data.rows.map(r=>({itemId:r.id,unitPrice:98765.43,total:123456.78})),
  materials:data.rows.flatMap(r=>r.materials.map(m=>({itemId:r.id,materialId:m.id,unitPrice:98765.43,total:123456.78})))})
const context=()=>({enabled:summary.enabled,disabledReason:summary.disabledReason,readOnly:summary.readOnly,intervalSec:summary.intervalSec,tenderId:summary.tenderId,
  objectId:summary.objectId,status:summary.status,deletedAt:summary.deletedAt,canEdit:summary.canEdit,binding:summary.binding})
async function fakeFetch(url,init={}){
  const path=new URL(url,location.origin)
  const call={path:path.pathname,query:Object.fromEntries(path.searchParams),method:init.method||'GET',body:init.body?JSON.parse(init.body):null,idempotencyKey:init.headers?.['Idempotency-Key']}
  state.calls.push(call)
  if(!enabled)return new Response('not found',{status:404})
  seedVersions()
  if(state.delay){const delay=state.delay(call);if(delay)await delay}
  if(state.fail){const failure=state.fail(call);if(failure)return err(failure.status||503,failure.code||'estimat_unavailable')}
  if(path.pathname==='/api/estimat/tenders/tender-1/live')return json(summary)
  if(path.pathname.endsWith('/live/refresh'))return json({refreshedCount:1})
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
      return json({...context(),tender:context(),slot,link,baseline,basis:projectEstimatBasis(basis),content:diff?.content||null,diff:diff?.diff||null,...(link.current?{prices:safePrices(data)}:{})})
    }
    if(lm[2]==='acknowledge'){
      if(call.body.expectedContentToken!==data.contentToken)return err(409,'conflict')
      ack.set(link.linkId,buildEstimatBasis(data));link.acknowledgedToken=data.contentToken;link.acknowledgedAt=now;bump(slot);return json({acknowledged:true})
    }
    if(lm[2]==='releases'){
      if(call.body.expectedContentToken!==data.contentToken)return err(409,'conflict')
      const r=release(uuid(seq++),Math.max(0,...link.releases.map(r=>r.seq))+1,data.contentToken,state.nextRelease);state.nextRelease={}
      link.releases.unshift(r);link.lastReleaseId=r.releaseId;link.releasedToken=data.contentToken;link.acknowledgedToken=data.contentToken;link.actuality='actual'
      releaseBases.set(link.linkId,buildEstimatBasis(data));ack.set(link.linkId,buildEstimatBasis(data));bump(slot);return json(r,201)
    }
    if(lm[2]==='unlink'){
      link.state='ended';link.current=false;link.source=null;link.fresh=false;link.endReason='unlinked';bump(slot);return json({unlinked:true})
    }
  }
  const rm=/^\/api\/estimat\/releases\/([^/]+)\/(.+)$/.exec(path.pathname)
  if(rm){
    const {slot,link,release:r}=lookupRelease(rm[1]);if(!r)return err(404,'not_found')
    if(rm[2]==='download')return json({presigned_url:'data:application/octet-stream;base64,UEsDBA==',expires_in:30,file_name:'Выпуск.xlsx'})
    if(rm[2]==='publish'){
      if(call.body.expectedTargetVersion!==slot.targetVersion)return err(409,'conflict')
      const docId=uuid(seq++);r.publishedAt=r.publishedAt||now;r.s3DocumentId=r.s3DocumentId||docId
      slot.currentPublication={publicationId:uuid(seq++),releaseId:r.releaseId,s3DocumentId:docId,publishedAt:now};bump(slot);return json({publication:slot.currentPublication})
    }
    if(rm[2]==='load-estimate'){
      const name=slot.estimateName||call.body.estimateName
      const db=window.__fakeDb,found=db.tender_estimate_versions.find(v=>v.estimate_name===name&&v.superseded_at==null)
      if((found?.id||null)!==call.body.expectedEstimateVersion||slot.targetVersion!==call.body.expectedTargetVersion)return err(409,'conflict')
      if(found)found.superseded_at=now
      for(const row of db.tender_estimate_items.filter(x=>x.estimate_name===name&&x.superseded_at==null))row.superseded_at=now
      const versionId=uuid(seq++),data=currentData.get(link.linkId),rows=r.empty?[]:data.rows.map((x,i)=>({id:uuid(seq++),tender_id:'tender-1',estimate_name:name,version_id:versionId,superseded_at:null,row_number:i+1,code:'Р',cost_name:x.description,unit:x.unit,work_volume:x.quantity,is_section:false}))
      db.tender_estimate_items.push(...rows);db.tender_estimate_versions.push({id:versionId,tender_id:'tender-1',estimate_name:name,seq:2,created_at:now,superseded_at:null,rows_count:rows.length})
      window.__fakeTouch('tender_estimate_items');window.__fakeTouch('tender_estimate_versions');slot.estimateName=name;bump(slot);return json({versionId})
    }
  }
  return err(404,'not_found')
}
export const estimat=createEstimatClient({fetchImpl:fakeFetch})
