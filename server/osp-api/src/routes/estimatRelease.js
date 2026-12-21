// Э7c: команды сотрудника. Право раздела, охват, статус, свежесть и CAS
// проверяет закрытое ядро; ни одного клиентского снимка, имени файла или S3 key.
import { z } from 'zod'
import { access, isEmployeeRole } from '../lib/access.js'
import { EstimatReleaseError } from '../lib/estimatReleaseStore.js'
import { ESTIMAT_NO_SCHEMA_CODES } from '../lib/estimatCapability.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'
import { isEstimatContentToken } from '../lib/estimatVorContract.js'
import { dbDeadlineError } from '../lib/db.js'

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
// Наружу — только код, текст и поля details из белого списка кода (их отбирает сам EstimatReleaseError), заголовок Retry-After.
function safeRefusal(reply,err) {
  const known=err instanceof EstimatReleaseError ? new EstimatReleaseError(err.code,err.details) : fail('estimat_unavailable')
  if(known.retryAfter)reply.header('Retry-After',String(known.retryAfter))
  return problem(reply,known.code,known.status,known.message,known.details)
}
const noSchema=err=>err?.noSchema===true || ESTIMAT_NO_SCHEMA_CODES.includes(err?.code) || ESTIMAT_NO_SCHEMA_CODES.includes(err?.cause?.code)

export function registerEstimatRelease(app,{estimat,db,isReadOnly,now=Date.now,operationMs=170_000}) {
  const {capability,release,abortSignal,config}=estimat
  const canWrite=()=>!abortSignal.aborted&&!isReadOnly()&&capability.active()&&capability.releaseSchemaReady()
  const alive=({signal,deadlineAt})=>!signal.aborted&&performance.now()<deadlineAt
  // book — только новая работа выпуска: ACK и повтор по ключу (read-only replay) книги EstiMat не требуют.
  const assertCreate=(dbOptions,requiresStorage,{book=false}={})=>{
    if(!alive(dbOptions)||!canWrite())throw fail('integration_disabled')
    if(requiresStorage&&!estimat.releaseStorageReady?.())throw fail('storage_unavailable')
    if(book&&!capability.bookAvailable?.())throw fail('book_not_in_api')
  }
  async function checkRelease(dbOptions) {
    if(!alive(dbOptions)||!release)throw fail('integration_disabled')
    await capability.refresh({external:false,dbOptions})
    if(!alive(dbOptions)||!capability.releaseSchemaReady())throw fail('integration_disabled')
  }
  const route=({method,url,body,allowReplay=false,notifications=false,handler})=>app.route({
    method,url,...(method==='GET'?{exposeHeadRoute:false}:{}),bodyLimit:16*1024,
    config:{access:access.user(body?WRITE:EMPLOYEE),...(body?{body}:{})},
    onSend:async(_request,reply,payload)=>{reply.header('Cache-Control','private, no-store');return payload},
    handler:async(request,reply)=>{
      const who=request.auth?.who
      if(!who?.userId||!isEmployeeRole(request.auth.roleRow))return safeRefusal(reply,fail('forbidden'))
      if(body&&!allowReplay&&isReadOnly())return problem(reply,READONLY_CODE,503,READONLY_TEXT)
      const controller=new AbortController()
      const disconnected=()=>{if(!reply.raw.writableEnded)controller.abort()}
      request.raw.once('aborted',disconnected);reply.raw.once('close',disconnected)
      if(request.raw.aborted||reply.raw.destroyed)disconnected()
      // В срок входит уже потраченное Fastify время на вход и разбор тела.
      const remaining=operationMs-reply.elapsedTime,deadlineAt=performance.now()+remaining
      if(remaining<=0)controller.abort()
      const timer=setTimeout(()=>controller.abort(),Math.max(1,Math.ceil(remaining)));timer.unref?.()
      const signal=AbortSignal.any([abortSignal,controller.signal]),dbOptions={signal,deadlineAt}
      try {
        // Явная валидация и здесь: маршрут безопасен даже при прямом тестовом вызове.
        const params=notifications? null:PARAMS.safeParse(request.params)
        const query=(notifications?NOTIFICATIONS:EMPTY).safeParse(request.query)
        const payload=body?.safeParse(request.body)
        if((params&&!params.success)||!query.success||(payload&&!payload.success))throw fail('invalid_request')
        return await handler({request,reply,who,signal,deadlineAt,dbOptions,id:params?.data.id,query:query.data,body:payload?.data})
      }catch(err){
        if(err?.commitUncertain){
          // После dispatch COMMIT отсутствие ACK — потерянный ответ, а не
          // обещание отката. Для выпуска тот же ключ восстановит done.
          request.log.warn({route:url,code:'commit_uncertain'},'estimat: ответ записи потерян')
          reply.hijack();reply.raw.destroy();return reply
        }
        if(noSchema(err)){
          if(notifications)capability.notificationsSchemaFailed();else capability.releaseSchemaFailed()
          return safeRefusal(reply,fail('integration_disabled'))
        }
        if(body&&isReadOnly()&&(!allowReplay||err?.code==='integration_disabled'||dbDeadlineError(err)))return problem(reply,READONLY_CODE,503,READONLY_TEXT)
        if(dbDeadlineError(err))return safeRefusal(reply,fail('integration_disabled'))
        if(!(err instanceof EstimatReleaseError))request.log.warn({route:url},'estimat: команда выпуска не выполнена')
        return safeRefusal(reply,err)
      }finally{
        clearTimeout(timer);request.raw.removeListener('aborted',disconnected);reply.raw.removeListener('close',disconnected)
      }
    },
  })
  route({method:'POST',url:'/api/estimat/links/:id/acknowledge',body:ACK,handler:async({who,id,body,dbOptions})=>{
    await checkRelease(dbOptions)
    assertCreate(dbOptions,false)
    return release.acknowledge(who,id,{expectedContentToken:body.expectedContentToken,...dbOptions})
  }})
  route({method:'POST',url:'/api/estimat/links/:id/releases',body:FORM,allowReplay:true,handler:async({request,reply,who,id,body,dbOptions})=>{
    const key=ID.safeParse(request.headers['idempotency-key'])
    if(!key.success)throw fail('invalid_request')
    await checkRelease(dbOptions)
    // Сначала точный read-only replay; ядро вызывает assertCreate только
    // при новой работе, в том числе после ожидания пула/ресурса.
    const result=await release.formRelease(who,id,{expectedContentToken:body.expectedContentToken,batchId:body.batchId??null,idempotencyKey:key.data,
      ...dbOptions,assertCreate:()=>assertCreate(dbOptions,true,{book:true})})
    // Полученный результат атомарной записи не превращаем в отказ из-за
    // позднего таймера/барьера. Повтор ключа возвращает сохранённый ответ.
    return reply.code(result.httpStatus).send(result.body)
  }})
  route({method:'GET',url:'/api/estimat/releases/:id/download',handler:async({who,id,dbOptions})=>{
    // Историческая книга доступна даже при выключенном live или ключе EstiMat.
    await checkRelease(dbOptions)
    if(!estimat.releaseStorageReady?.())throw fail('storage_unavailable')
    return release.downloadRelease(who,id,dbOptions)
  }})
  route({method:'GET',url:'/api/estimat/notifications',notifications:true,handler:async({who,dbOptions,query})=>{
    if(!alive(dbOptions)||!db||isReadOnly())throw fail('integration_disabled')
    await capability.refresh({external:false,dbOptions})
    if(!alive(dbOptions)||isReadOnly()||!capability.notificationsSchemaReady()||!capability.active())throw fail('integration_disabled')
    let raw
    try {
      raw=await db.read(who,async tx=>(await tx.query('select osp_private.estimat_notifications($1,$2,$3) as r',
        [query.cursor??null,config.liveIntervalSec,new Date(now())])).rows[0].r,dbOptions)
    }catch(err){if(err?.code==='EM403')throw fail('forbidden');throw err}
    if(!alive(dbOptions)||isReadOnly()||!capability.notificationsSchemaReady()||!capability.active())throw fail('integration_disabled')
    // Zod отбрасывает любое новое поле SQL. Только компактные метаданные.
    const out=PAGE.safeParse(raw)
    if(!out.success)throw fail('estimat_unavailable')
    return out.data
  }})
}
