// Один чистый planner для браузера и службы, плюс фактический транспорт
// mapping без секретов/сетевых обращений.
import { describe,it } from 'node:test'
import assert from 'node:assert/strict'
import * as browser from '../../src/utils/supplyAutoImport.js'
import * as server from '../../server/osp-api/src/shared/supplyAutoImport.js'
import { createEstimatSupplyMappingClient,applyEstimatSupplyMapping } from '../../src/api/estimatSupplyMappingClient.js'
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const doc=(n,over={})=>({id:id(n),file_name:'Хэш_'+n+'.xlsx',created_at:'2026-12-11T'+String(n).padStart(2,'0')+':00:00Z',
  version_group_id:id(1),...over})
const pos=[{name:'Материал',unit:'м',volume:7,k:'материал'}]
const sigs=new Map([['A',{count:2,latest:'2026-12-11T12:00:00Z'}]])
const docs=new Map([['A',pos]])
const tab=(over={})=>({id:id(100),estimate_name:'A',source:'vor_tab',source_version:browser.estimateVersion(sigs.get('A')),
  s3_document_id:null,row_version:1,positions:pos,positions_count:1,...over})
const fileSource=(d,over={})=>({id:id(101),estimate_name:'H',source:'vor_file',s3_document_id:d.id,
  source_version:browser.fileVersion(d),positions:pos,positions_count:1,row_version:1,...over})
const mapDoc=d=>applyEstimatSupplyMapping([d],[{documentId:d.id,estimateName:'A',boundSourceId:null}])[0]

describe('Сопоставление файлов EstiMat: транспорт браузера',()=>{
  const response=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}})
  it('сессия: ровно один GET на тендер, обычные doc id/имя, всё остальное запрещено',async()=>{
    const calls=[]
    const load=createEstimatSupplyMappingClient({enabled:()=>true,getToken:async()=>null,fetchImpl:async(url,opts)=>{
      calls.push({url,opts});return response({mappings:[{documentId:id(2),estimateName:'А',boundSourceId:null}]})
    }})
    const mapping=await load(id(1))
    assert.equal(calls.length,1);assert.equal(calls[0].url,'/api/estimat/tenders/'+id(1)+'/supply-mapping')
    assert.equal(calls[0].opts.method,'GET');assert.deepEqual(calls[0].opts.headers,{})
    assert.deepEqual(applyEstimatSupplyMapping([doc(2),doc(3)],mapping),[{...doc(2),estimate_name_hint:'А',bound_source_id_hint:null},doc(3)])
    const invalid=createEstimatSupplyMappingClient({enabled:()=>true,getToken:async()=>null,fetchImpl:async()=>response({mappings:[{documentId:id(2),estimateName:'А',price:1}]})})
    await assert.rejects(invalid(id(1)),{code:'mapping_unavailable'})
  })
  it('старый транспорт и явное отсутствие схемы — прежняя эвристика; сеть/403/404/общий 503 — отказ',async()=>{
    const old=createEstimatSupplyMappingClient({enabled:()=>false,getToken:async()=>assert.fail(),fetchImpl:async()=>assert.fail()})
    assert.deepEqual(await old(id(1)),[])
    const make=(fetchImpl)=>createEstimatSupplyMappingClient({enabled:()=>true,getToken:async()=>null,fetchImpl})
    assert.deepEqual(await make(async()=>response({error:'mapping_schema_missing'},503))(id(1)),[])
    await assert.rejects(make(async()=>{throw Error('синтетика')})(id(1)),{code:'mapping_unavailable'})
    for(const status of [403,404,503])await assert.rejects(make(async()=>response({error:'другой отказ'},status))(id(1)),
      {code:status===403?'mapping_forbidden':'mapping_unavailable'})
    await assert.rejects(make(async()=>response({mappings:[{documentId:id(2),estimateName:'А',boundSourceId:null},{documentId:id(2),estimateName:'Б',boundSourceId:null}]}))(id(1)),
      {code:'mapping_unavailable'})
  })
  it('409 mapping_conflict — свой код и короткий текст сервера, а не общий сбой', async () => {
    const make = (fetchImpl) => createEstimatSupplyMappingClient({ enabled: () => true, getToken: async () => null, fetchImpl })
    const text = 'Сопоставление файлов неоднозначно — проверьте списки снабжения'
    await assert.rejects(make(async () => response({ code: 'mapping_conflict', error: text }, 409))(id(1)),
      { code: 'mapping_conflict', status: 409, message: text })
    await assert.rejects(make(async () => response({ code: 'mapping_conflict', error: 'x'.repeat(301) }, 409))(id(1)),
      { code: 'mapping_conflict', message: /неоднозначно/ })
    await assert.rejects(make(async () => response({ code: 'conflict', error: text }, 409))(id(1)), { code: 'mapping_unavailable' })
  })
})

for(const [name,planner] of [['браузер',browser],['служба',server]])describe('Авторитетный planner: '+name,()=>{
  it('W A с ценой: mapped filename не создаёт второй список, новая версия та же строка',()=>{
    const f=mapDoc(doc(2)),a=tab()
    const plan=planner.planFileImports([f],[a],['A'])
    assert.equal(plan.jobs.length,1);assert.equal(plan.jobs[0].name,'A');assert.equal(plan.jobs[0].existing,a)
    const saved=fileSource(f,{id:a.id,estimate_name:'A'})
    const f2=mapDoc(doc(3,{version_ids:[f.id,id(3)]}))
    const next=planner.planFileImports([f2],[saved],['A'])
    assert.equal(next.jobs.length,1);assert.equal(next.jobs[0].existing,saved);assert.equal(next.jobs[0].name,'A')
    assert.equal(planner.planFileImports([f],[saved],[]).jobs.length,0)
    const unrelated=doc(4,{version_group_id:id(9),file_name:'A.xlsx'})
    const hintConflict=planner.planFileImports([f,unrelated],[fileSource(unrelated,{estimate_name:'A'})],['A'])
    assert.equal(hintConflict.conflicts.length,1);assert.equal(hintConflict.conflicts[0].doc.id,f.id)
    assert.equal(planner.targetNameForFile(f,[fileSource(unrelated,{estimate_name:'A'})],['A']),null)
  })
  it('удалены все документы: точный обычный source id главнее имени W и старых prior ids',()=>{
    const old=doc(2),p=mapDoc(doc(5)),h=fileSource(old,{s3_document_id:null}),a=tab()
    const fresh={...p,bound_source_id_hint:h.id}
    const [job]=planner.planFileImports([fresh],[a,h],['A']).jobs
    assert.equal(job.existing,h);assert.equal(job.name,'H')
    const aFile={...h,id:a.id,estimate_name:'A'}
    assert.equal(planner.planFileImports([{...p,bound_source_id_hint:a.id}],[aFile],['A']).jobs[0].existing,aFile)
    assert.equal(planner.planFileImports([fresh],[a],['A']).conflicts.length,1)
    const moved=fileSource(doc(4,{version_group_id:id(9)}),{id:h.id,prior_document_ids:[fresh.id]})
    assert.equal(planner.planFileImports([fresh],[a,moved],['A']).conflicts.length,1)
    assert.equal(planner.planFileImports([p],[a,moved],['A']).jobs[0].existing,a)
    assert.equal(planner.planFileImports([{...p,binding_conflict:true}],[a,h],['A']).conflicts.length,1)
    assert.deepEqual(planner.pendingViewerFileJobs([job],[{doc:null,name:'A'}]),[job])
    assert.deepEqual(planner.pendingViewerFileJobs([job],[{doc:job.doc}]),[])
  })
  it('обратная H с ценой: подтверждённая группа гасит A, точное доказательство переживает удаление; чужая H не трогается',()=>{
    const f=mapDoc(doc(2)),a=tab(),h=fileSource(f)
    const plan=planner.planFileImports([f],[a,h],['A'])
    assert.equal(plan.jobs.length,0)
    const shadow=planner.shadowedTabNames([f],[a,h])
    assert.ok(shadow.has('A'))
    const [zero]=planner.planTabImports([a,h],docs,sigs,shadow)
    assert.equal(zero.name,'A');assert.deepEqual(zero.positions,[])
    assert.equal(zero.version,'vor2-shadow:'+h.id+':'+f.id)
    const view=planner.currentSourceViews([a,h],sigs,docs,shadow)
    assert.equal(view[0].positions_count,0);assert.equal(view[1],h)
    const a0={...a,positions:[],positions_count:0,source_version:zero.version}
    const orphan={...h,s3_document_id:null}
    const recovery=planner.planShadowRecovery([a0,orphan],sigs,new Map())
    assert.equal(recovery.jobs.length,1);assert.equal(recovery.jobs[0].existing,orphan)
    assert.equal(planner.planTabImports([a0,orphan],docs,sigs,new Map()).length,0,'сначала zero H под CAS')
    const recoveringView=planner.currentSourceViews([a0,orphan],sigs,docs,new Map())
    assert.equal(recoveringView[0].positions_count,1);assert.equal(recoveringView[1].positions_count,0)
    const cleared={...orphan,positions:[],positions_count:0}
    const [restore]=planner.planTabImports([a0,cleared],docs,sigs,new Map())
    assert.equal(restore.name,'A');assert.deepEqual(restore.positions,pos)
    const unrelated=doc(4,{version_group_id:id(9)})
    const rebound=fileSource(unrelated,{id:h.id})
    assert.equal(planner.planShadowRecovery([a0,rebound],sigs,new Map()).jobs.length,0)
    const reboundView=planner.currentSourceViews([a0,rebound],sigs,docs,new Map())
    assert.equal(reboundView[1],rebound)
    const unknownOrphan={...rebound,s3_document_id:null}
    const uncertain=planner.planShadowRecovery([a0,unknownOrphan],sigs,new Map())
    assert.equal(uncertain.jobs.length,0);assert.equal(uncertain.conflicts.length,1)
    assert.equal(planner.planTabImports([a0,unknownOrphan],docs,sigs,new Map()).length,0)
    // Неразобранная группа или совпавший только prior id не скрывает W.
    assert.equal(planner.shadowedTabNames([f],[a,{...h,source_version:null}]).size,0)
    assert.equal(planner.shadowedTabNames([f],[a,{...h,s3_document_id:unrelated.id,prior_document_ids:[f.id]}]).size,0)
  })
})
