// Э8b. Публикация готовой книги и загрузка её неизменяемого базиса —
// независимые действия сотрудника. Обычные файлы снабжения имеют отдельное
// scoped чтение, в том числе когда опрос EstiMat выключен.
import {z} from 'zod'
import {access,isEmployeeRole} from '../lib/access.js'
import {EstimatPublicationError} from '../lib/estimatPublicationStore.js'
import {ESTIMAT_NO_SCHEMA_CODES} from '../lib/estimatCapability.js'
import {READONLY_CODE,READONLY_TEXT} from '../lib/writeBarrier.js'
import {dbDeadlineError} from '../lib/db.js'

const EMPLOYEE={require:'employee',deny:'Только сотрудники'}
const WRITE={...EMPLOYEE,rate:{limiter:'estimatRelease',deny:'Слишком часто — повторите через минуту'}}
const GUID=z.guid().transform(v=>v.toLowerCase())
const PARAMS=z.strictObject({id:GUID}),EMPTY=z.strictObject({})
const VERSION=z.string().regex(/^[1-9][0-9]{0,9}$/)
const PUBLISH=z.strictObject({expectedTargetVersion:VERSION})
const LOAD=z.strictObject({expectedTargetVersion:VERSION,expectedEstimateVersion:GUID.nullable(),
  estimateName:z.string().trim().min(1).max(500).refine(v=>!v.includes('\u0000')).optional()})
const MAPPING=z.object({mappings:z.array(z.object({documentId:GUID,estimateName:z.string().min(1).max(500),boundSourceId:GUID.nullable()}))})
const PUBLICATION_ERRORS=new Set(['empty','too_large','too_many','bid_position_limits'])
const fail=code=>new EstimatPublicationError(code)
const noSchema=err=>err?.noSchema===true||ESTIMAT_NO_SCHEMA_CODES.includes(err?.code)||ESTIMAT_NO_SCHEMA_CODES.includes(err?.cause?.code)
const problem=(reply,code,status,error,details)=>reply.code(status).send({code,error,...(details?{details}:{})})
const missing=reply=>reply.code(503).send({error:'mapping_schema_missing'})
function refusal(reply,err){
  const known=err instanceof EstimatPublicationError?new EstimatPublicationError(err.code):fail('publication_unavailable')
  let details
  if(known.code==='publication_incompatible'&&PUBLICATION_ERRORS.has(err?.details?.publicationError))details={publicationError:err.details.publicationError}
  if(known.code==='target_version_conflict'&&VERSION.safeParse(err?.details?.currentTargetVersion).success)details={currentTargetVersion:err.details.currentTargetVersion}
  return problem(reply,known.code,known.status,known.message,details)
}

export function registerEstimatPublication(app,{estimat,db,isReadOnly,legacyPortal=false,operationMs=170_000}){
  const {capability,publication,abortSignal,config}=estimat
  const alive=({signal,deadlineAt})=>!signal.aborted&&performance.now()<deadlineAt
  const writable=()=>!abortSignal.aborted&&!isReadOnly()&&config.live===true&&capability.publicationSchemaReady()
  async function requirePublication(dbOptions,storage){
    if(!alive(dbOptions)||!publication)throw fail('integration_disabled')
    await capability.refresh({external:false,dbOptions})
    if(!alive(dbOptions)||!writable())throw fail('integration_disabled')
    if(storage&&!estimat.publicationStorageReady?.())throw fail('storage_unavailable')
  }
  const route=({method,url,body,mapping=false,handler})=>app.route({
    method,url,...(method==='GET'?{exposeHeadRoute:false}:{}),bodyLimit:16*1024,
    config:{access:access.user(body?WRITE:EMPLOYEE),...(body?{body}:{})},
    onSend:async(_request,reply,payload)=>{reply.header('Cache-Control','private, no-store');return payload},
    handler:async(request,reply)=>{
      const who=request.auth?.who
      if(!who?.userId||!isEmployeeRole(request.auth.roleRow))return refusal(reply,fail('forbidden'))
      if(body&&isReadOnly())return problem(reply,READONLY_CODE,503,READONLY_TEXT)
      const controller=new AbortController(),disconnected=()=>{if(!reply.raw.writableEnded)controller.abort()}
      request.raw.once('aborted',disconnected);reply.raw.once('close',disconnected)
      if(request.raw.aborted||reply.raw.destroyed)disconnected()
      const remaining=operationMs-reply.elapsedTime,deadlineAt=performance.now()+remaining
      if(remaining<=0)controller.abort()
      const timer=setTimeout(()=>controller.abort(),Math.max(1,Math.ceil(remaining)));timer.unref?.()
      const dbOptions={signal:AbortSignal.any([abortSignal,controller.signal]),deadlineAt}
      try{
        const params=PARAMS.safeParse(request.params),query=EMPTY.safeParse(request.query),payload=body?.safeParse(request.body)
        if(!params.success||!query.success||(payload&&!payload.success))throw fail('invalid_request')
        return await handler({reply,who,id:params.data.id,body:payload?.data,dbOptions})
      }catch(err){
        if(err?.commitUncertain){
          // После отправки COMMIT неизвестный исход — потерянный ответ.
          // Перечитывание текущего слота/версии, а не повтор с устаревшим CAS.
          request.log.warn({route:url,code:'commit_uncertain'},'estimat: ответ записи потерян')
          reply.hijack();reply.raw.destroy();return reply
        }
        if(noSchema(err)&&!mapping){capability.publicationSchemaFailed();return refusal(reply,fail('integration_disabled'))}
        if(body&&isReadOnly())return problem(reply,READONLY_CODE,503,READONLY_TEXT)
        if(dbDeadlineError(err))return refusal(reply,fail('integration_disabled'))
        if(!(err instanceof EstimatPublicationError))request.log.warn({route:url},'estimat: действие с выпуском не выполнено')
        return refusal(reply,err)
      }finally{clearTimeout(timer);request.raw.removeListener('aborted',disconnected);reply.raw.removeListener('close',disconnected)}
    },
  })
  route({method:'POST',url:'/api/estimat/releases/:id/publish',body:PUBLISH,handler:async({who,id,body,dbOptions})=>{
    await requirePublication(dbOptions,true)
    return publication.publish(who,id,{expectedTargetVersion:body.expectedTargetVersion,...dbOptions})
  }})
  route({method:'POST',url:'/api/estimat/releases/:id/load-estimate',body:LOAD,handler:async({who,id,body,dbOptions})=>{
    await requirePublication(dbOptions,false)
    return publication.loadEstimate(who,id,{expectedTargetVersion:body.expectedTargetVersion,expectedEstimateVersion:body.expectedEstimateVersion,
      ...(body.estimateName!==undefined?{estimateName:body.estimateName}:{}),...dbOptions})
  }})
  route({method:'GET',url:'/api/estimat/tenders/:id/supply-mapping',mapping:true,handler:async({reply,who,id,dbOptions})=>{
    if(!alive(dbOptions))throw fail('publication_unavailable')
    if(!db){
      // Подлинный старый портал не использует шлюз Яндекса. На новом
      // отсутствие direct DB — сбой, а не разрешение на прежнюю эвристику.
      if(legacyPortal===true)return missing(reply)
      throw fail('publication_unavailable')
    }
    // Не используем общий снимок capability: неподтверждённый/просроченный
    // epoch не является доказательством отсутствия функции. Реальные права
    // проверяет сама функция в транзакции сотрудника.
    let raw
    try{raw=await db.read(who,async tx=>(await tx.query('select osp_private.estimat_supply_mapping($1) as r',[id])).rows[0].r,dbOptions)}
    catch(err){
      if(err?.code==='EM403')throw fail('forbidden')
      if(err?.code==='EM404')throw fail('tender_not_found')
      if(err?.code==='EM409'&&err.message==='mapping_conflict')return problem(reply,'mapping_conflict',409,'Сопоставление файлов неоднозначно — проверьте списки снабжения')
      if(noSchema(err)){
        // Fallback только при достоверном отсутствии именно helper. Сбой
        // зависимой таблицы/сети/права нельзя превратить в угадывание имени.
        if(!alive(dbOptions))throw fail('publication_unavailable')
        const row=await db.read(null,async tx=>(await tx.query("select to_regprocedure('osp_private.estimat_supply_mapping(uuid)') is not null as \"exists\"")).rows[0],dbOptions)
        if(alive(dbOptions)&&row?.exists===false)return missing(reply)
      }
      throw err
    }
    if(!alive(dbOptions))throw fail('publication_unavailable')
    const out=MAPPING.safeParse(raw)
    if(!out.success||new Set(out.data.mappings.map(m=>m.documentId)).size!==out.data.mappings.length)throw fail('publication_unavailable')
    return out.data
  }})
}
