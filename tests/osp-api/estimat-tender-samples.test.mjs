// У6: зафиксированные фактические ответы HTTP Tender (не исходные образцы EstiMat).
import { describe,it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { SAMPLE_DIR } from './lib/estimat-tender-samples.mjs'
import { VOR_DIVISIONS } from '../../src/utils/vorDivisions.js'
import { TENDER_LIST_REFUSALS,TENDER_VOR_LINK_REFUSALS,isEstimatContentToken } from '../../server/osp-api/src/lib/estimatVorContract.js'
const read=file=>JSON.parse(fs.readFileSync(path.join(SAMPLE_DIR,file+'.json'),'utf8'))
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v)&&v.length===36
const keys=(v,expected)=>assert.deepEqual(Object.keys(v).sort(),expected.sort())
const successNames=['get-bound','get-bound-divisions','get-not-bound','get-disabled','post-created','post-replaced','post-replay-created','post-replay-replaced']
const refusalNames=[...Object.keys(TENDER_LIST_REFUSALS).map(c=>'get-refusal-'+c),...Object.keys(TENDER_VOR_LINK_REFUSALS).map(c=>'post-refusal-'+c)]
const all=[...successNames,...refusalNames]
describe('У6: фактические образцы Tender',()=>{
  it('ровно 35 обменов и зафиксированные SHA-256, без ключей/цен',()=>{
    const files=fs.readdirSync(SAMPLE_DIR).filter(n=>n.endsWith('.json')).sort()
    assert.deepEqual(files,all.map(n=>n+'.json').sort())
    const checks=fs.readFileSync(path.join(SAMPLE_DIR,'SHA256SUMS'),'utf8').trim().split('\n')
    assert.deepEqual(checks,files.map(file=>createHash('sha256').update(fs.readFileSync(path.join(SAMPLE_DIR,file))).digest('hex')+'  '+file))
    for(const n of all){
      const s=read(n),r=s.response
      assert.ok(uuid(r.headers['X-Correlation-Id']))
      assert.match(s.request.url,/^\/api\/integration\/v1\/tenders(?:\?|\/)/)
      assert.equal(r.headers['X-Correlation-Id'],s.request.headers['X-Correlation-Id'])
      assert.doesNotMatch(JSON.stringify(s),/osp_est_|estm_example|"(?:unitPrice|total|priceToken|payloadSha256|apiKeyId)"\s*:/)
    }
  })
  it('GET: три состояния привязки и точная форма связанных/ручных слотов',()=>{
    // get-bound — ответ без миграции 20270417 (прежняя форма), get-bound-divisions — после неё.
    for(const [name,state] of [['get-bound','bound'],['get-bound-divisions','bound'],['get-not-bound','not_bound'],['get-disabled','disabled']]){
      const s=read(name),r=s.response,withDivisions=name==='get-bound-divisions'
      assert.equal(r.status,200);assert.equal(r.body.binding.state,state)
      keys(r.body,['binding','items','nextCursor',...(withDivisions?['divisions']:[])]);keys(r.body.binding,['state','objectId','objectName'])
      if(state!=='bound'){assert.deepEqual(r.body.items,[]);continue}
      assert.ok(r.body.items.length)
      if(withDivisions){
        assert.deepEqual(r.body.divisions,VOR_DIVISIONS.map(d=>({code:d.value,label:d.label})),'справочник совпадает с src/utils/vorDivisions.js')
        const codes=r.body.divisions.map(d=>d.code)
        assert.ok(r.body.items.every(t=>t.division===null||codes.includes(t.division)))
        assert.ok(r.body.items.some(t=>t.division===null)&&r.body.items.some(t=>t.division!==null))
      }
      for(const t of r.body.items){
        keys(t,['tenderId','number','name','status','type','url','canAttach','canCreateVor','vors',...(withDivisions?['division']:[])])
        assert.ok(uuid(t.tenderId));assert.equal(t.type,'main')
        keys(t.status,['code','label']);assert.ok(['request','vor_prep','procedure','summary','suspended'].includes(t.status.code))
        for(const v of t.vors){
          keys(v,['targetVorId','name','kind','canAttach','targetVersion','link','actuality'])
          assert.ok(uuid(v.targetVorId));assert.equal(typeof v.targetVersion,'string')
          if(v.kind==='manual'){assert.equal(v.link,null);assert.equal(v.actuality,null)}
          else{
            assert.equal(v.kind,'linked');keys(v.link,['linkId','sourceProjectId','sourceEstimateId','sourceVorId','sourceVorNo','linkedAt','linkedByName','releasedToken','lastSeenToken'])
            assert.ok(uuid(v.link.linkId));assert.ok(['actual','changed','not_released','source_unavailable','unknown'].includes(v.actuality))
          }
        }
      }
    }
  })
  it('POST: создание/замена и оба повтора сохраняют исходный HTTP-код и тело',()=>{
    for(const [name,status] of [['created',201],['replaced',200]]){
      const r=read('post-'+name).response,replay=read('post-replay-'+name).response
      assert.equal(r.status,status);assert.equal(replay.status,status);assert.deepEqual(replay.body,r.body)
      keys(r.body,['linkId','targetVorId','targetVersion','sourceContentToken','status','actuality','replaced','url'])
      assert.ok(uuid(r.body.linkId));assert.ok(uuid(r.body.targetVorId));assert.equal(typeof r.body.targetVersion,'string')
      assert.ok(isEstimatContentToken(r.body.sourceContentToken));assert.equal(r.body.status,'linked');assert.equal(r.body.actuality,'not_released')
      if(name==='created')assert.equal(r.body.replaced,null)
      else keys(r.body.replaced,['linkId','sourceVorId'])
    }
  })
  it('все допустимые отказы GET/POST и только согласованные details/Retry-After',()=>{
    for(const [method,codes] of [['get',TENDER_LIST_REFUSALS],['post',TENDER_VOR_LINK_REFUSALS]])for(const [code,http] of Object.entries(codes)){
      const r=read(method+'-refusal-'+code).response,b=r.body
      assert.equal(r.status,http,method+'/'+code);assert.equal(b.error,code)
      assert.equal(b.correlationId,r.headers['X-Correlation-Id']);assert.match(b.message,/\p{Script=Cyrillic}/u)
      keys(b,['error','message','correlationId',...(b.details?['details']:[])])
      if(code==='rate_limited'||code==='idempotency_in_progress')assert.ok(Number(r.headers['Retry-After'])>0)
      if(code==='source_changed'){keys(b.details,['contentToken']);assert.ok(isEstimatContentToken(b.details.contentToken))}
      else if(code==='source_too_large'){keys(b.details,['limitBytes']);assert.equal(b.details.limitBytes,32*1024*1024)}
      else if(code==='target_version_conflict'){keys(b.details,['currentTargetVersion']);assert.equal(typeof b.details.currentTargetVersion,'string')}
      else if(code==='replace_confirmation_required')keys(b.details,['linkId','sourceVorId','sourceVorNo','linkedByName'])
      else assert.equal(b.details,undefined)
    }
    // Эти отказы не могут возникнуть при создании нового слота. Они сняты
    // с того же настоящего занятого слота, что и успешное создание/замена.
    const created=read('post-created'),confirm=read('post-refusal-replace_confirmation_required'),stale=read('post-refusal-target_version_conflict')
    const target=created.response.body
    for(const s of [confirm,stale])assert.equal(s.request.body.targetVorId,target.targetVorId)
    assert.equal(confirm.request.body.expectedTargetVersion,target.targetVersion)
    assert.equal(confirm.request.body.replaceConfirmed,false)
    assert.equal(confirm.response.body.details.linkId,target.linkId)
    assert.equal(confirm.response.body.details.sourceVorId,created.request.body.sourceVorId)
    assert.notEqual(stale.request.body.expectedTargetVersion,stale.response.body.details.currentTargetVersion)
    assert.equal(stale.response.body.details.currentTargetVersion,target.targetVersion)
  })
})
