// Э7c: команды сотрудника. Право раздела, охват, статус, свежесть и CAS
// проверяет закрытое ядро; ни одного клиентского снимка, имени файла или S3 key.
import { z } from 'zod'
import { access, isEmployeeRole } from '../lib/access.js'
import { EstimatReleaseError } from '../lib/estimatReleaseStore.js'
import { ESTIMAT_NO_SCHEMA_CODES } from '../lib/estimatCapability.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'
import { isEstimatContentToken } from '../lib/estimatVorContract.js'

const EMPLOYEE = { require: 'employee', deny: 'Только сотрудники' }
const WRITE = { ...EMPLOYEE, rate: { limiter: 'estimatRelease', deny: 'Слишком часто — повторите через минуту' } }
const ID = z.guid().transform(v=>v.toLowerCase())
const PARAMS = z.strictObject({ id: ID })
const EMPTY = z.strictObject({})
const TOKEN = z.string().refine(isEstimatContentToken)
const ACK = z.strictObject({ expectedContentToken: TOKEN })
const FORM = z.strictObject({ expectedContentToken: TOKEN, batchId: ID.optional() })
const NOTIFICATIONS = z.strictObject({ cursor: ID.optional() })
const ITEM = z.object({ linkId: ID, slotId: ID, tenderId: ID, objectId: ID, tenderNumber: z.string().nullable(), objectName: z.string(),
  slotName: z.string(), contentToken: TOKEN, checkedAt: z.string().refine(v=>Number.isFinite(Date.parse(v))) })
const PAGE = z.object({ items: z.array(ITEM).max(100), nextCursor: ID.nullable() })
const fail = code=>new EstimatReleaseError(code)
const problem = (reply,code,status,error,details)=>reply.code(status).send({code,error,...(details ? {details} : {})})
function safeRefusal(reply,err) {
  const known=err instanceof EstimatReleaseError ? new EstimatReleaseError(err.code) : fail('estimat_unavailable')
  const details=known.code==='source_changed'&&isEstimatContentToken(err?.details?.currentContentToken)
    ? {currentContentToken:err.details.currentContentToken} : undefined
  if(known.retryAfter)reply.header('Retry-After',String(known.retryAfter))
  return problem(reply,known.code,known.status,known.message,details)
}
const noSchema=err=>err?.noSchema===true || ESTIMAT_NO_SCHEMA_CODES.includes(err?.code) || ESTIMAT_NO_SCHEMA_CODES.includes(err?.cause?.code)

export function registerEstimatRelease(app,{estimat,db,isReadOnly,now=Date.now,operationMs=170_000}) {
  const {capability,release,abortSignal,config}=estimat
  const canWrite=()=>!abortSignal.aborted&&!isReadOnly()&&capability.active()&&capability.releaseSchemaReady()
  async function checkRelease(signal,write,requiresStorage) {
    if(signal.aborted||!release)throw fail('integration_disabled')
    await capability.refresh({external:false})
    if(signal.aborted||!capability.releaseSchemaReady())throw fail('integration_disabled')
    if(write&&!canWrite())throw fail('integration_disabled')
    if(requiresStorage&&!estimat.releaseStorageReady?.())throw fail('storage_unavailable')
  }
  const route=({method,url,body,notifications=false,handler})=>app.route({
    method,url,...(method==='GET'?{exposeHeadRoute:false}:{}),bodyLimit:16*1024,
    config:{access:access.user(body?WRITE:EMPLOYEE),...(body?{body}:{})},
    onSend:async(_request,reply,payload)=>{reply.header('Cache-Control','private, no-store');return payload},
    handler:async(request,reply)=>{
      const who=request.auth?.who
      if(!who?.userId||!isEmployeeRole(request.auth.roleRow))return safeRefusal(reply,fail('forbidden'))
      if(body&&isReadOnly())return problem(reply,READONLY_CODE,503,READONLY_TEXT)
      const controller=new AbortController()
      const disconnected=()=>{if(!reply.raw.writableEnded)controller.abort()}
      request.raw.once('aborted',disconnected);reply.raw.once('close',disconnected)
      if(request.raw.aborted||reply.raw.destroyed)disconnected()
      const timer=setTimeout(()=>controller.abort(),operationMs);timer.unref?.()
      const signal=AbortSignal.any([abortSignal,controller.signal])
      try {
        // Явная валидация и здесь: маршрут безопасен даже при прямом тестовом вызове.
        const params=notifications? null:PARAMS.safeParse(request.params)
        const query=(notifications?NOTIFICATIONS:EMPTY).safeParse(request.query)
        const payload=body?.safeParse(request.body)
        if((params&&!params.success)||!query.success||(payload&&!payload.success))throw fail('invalid_request')
        return await handler({request,reply,who,signal,id:params?.data.id,query:query.data,body:payload?.data})
      }catch(err){
        if(noSchema(err)){
          if(notifications)capability.notificationsSchemaFailed();else capability.releaseSchemaFailed()
          return safeRefusal(reply,fail('integration_disabled'))
        }
        if(body&&isReadOnly())return problem(reply,READONLY_CODE,503,READONLY_TEXT)
        if(!(err instanceof EstimatReleaseError))request.log.warn({route:url},'estimat: команда выпуска не выполнена')
        return safeRefusal(reply,err)
      }finally{
        clearTimeout(timer);request.raw.removeListener('aborted',disconnected);reply.raw.removeListener('close',disconnected)
      }
    },
  })
  route({method:'POST',url:'/api/estimat/links/:id/acknowledge',body:ACK,handler:async({who,id,body,signal})=>{
    await checkRelease(signal,true,false)
    return release.acknowledge(who,id,{expectedContentToken:body.expectedContentToken,signal})
  }})
  route({method:'POST',url:'/api/estimat/links/:id/releases',body:FORM,handler:async({request,reply,who,id,body,signal})=>{
    const key=ID.safeParse(request.headers['idempotency-key'])
    if(!key.success)throw fail('invalid_request')
    await checkRelease(signal,true,true)
    const result=await release.formRelease(who,id,{expectedContentToken:body.expectedContentToken,batchId:body.batchId??null,idempotencyKey:key.data,signal})
    // Полученный результат атомарной записи не превращаем в отказ из-за
    // позднего таймера/барьера. Повтор ключа возвращает сохранённый ответ.
    return reply.code(result.httpStatus).send(result.body)
  }})
  route({method:'GET',url:'/api/estimat/releases/:id/download',handler:async({who,id,signal})=>{
    // Историческая книга доступна даже при выключенном live или ключе EstiMat.
    await checkRelease(signal,false,true)
    return release.downloadRelease(who,id,{signal})
  }})
  route({method:'GET',url:'/api/estimat/notifications',notifications:true,handler:async({who,signal,query})=>{
    if(signal.aborted||!db)throw fail('integration_disabled')
    await capability.refresh({external:false})
    if(signal.aborted||!capability.notificationsSchemaReady()||!capability.active())throw fail('integration_disabled')
    let raw
    try {
      raw=await db.read(who,async tx=>(await tx.query('select osp_private.estimat_notifications($1,$2,$3) as r',
        [query.cursor??null,config.liveIntervalSec,new Date(now())])).rows[0].r)
    }catch(err){if(err?.code==='EM403')throw fail('forbidden');throw err}
    if(signal.aborted||!capability.active())throw fail('integration_disabled')
    // Zod отбрасывает любое новое поле SQL. Только компактные метаданные.
    const out=PAGE.safeParse(raw)
    if(!out.success)throw fail('estimat_unavailable')
    return out.data
  }})
}
