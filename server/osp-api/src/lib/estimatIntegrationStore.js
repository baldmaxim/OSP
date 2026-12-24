// Э6а. Ядро входящей интеграции EstiMat. Никаких сетевых вызовов, маршрутов или
// выдач шлюзу: caller уже проверил ключ/сопоставил sub и держит семафор content.
// Создание и замена — только этим входящим путём; из ОСП разрешена лишь отвязка.
import { createHash, randomUUID } from 'node:crypto'
import { validateVorContent, isEstimatContentToken, TENDER_VOR_LINK_REFUSALS } from './estimatVorContract.js'
import { EstimatLiveStoreError, decodeEstimatContent } from './estimatLiveStore.js'
import { buildEstimatBasis, estimatActuality } from '../shared/estimatLiveDiff.js'
import { shownMainTenderStatus } from '../shared/tenderStatuses.js'
import { VOR_DIVISIONS } from '../shared/vorDivisions.js'
import { DB_COMMIT_UNCERTAIN, DB_DEADLINE, dbDeadlineError } from './db.js'
import { ESTIMAT_NO_SCHEMA_CODES } from './estimatCapability.js'

export const ESTIMAT_LINK_ROUTE = 'vor-links'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA = /^[0-9a-f]{64}$/
const ACTUALITIES = new Set(['actual','changed','not_released','source_unavailable','unknown'])
const STATUS_CODE = Object.freeze({
  'Заявка на тендер':'request','Подготовка ВОР':'vor_prep','Идет тендерная процедура':'procedure',
  'Подведение итогов':'summary','Приостановка тендера':'suspended',
})
// Справочник подразделений в ответе списка: коды и подписи — src/utils/vorDivisions.js.
const DIVISIONS = Object.freeze(VOR_DIVISIONS.map(d=>Object.freeze({code:d.value,label:d.label})))
const MSG = Object.freeze({
  invalid_request:'Неверные данные запроса',
  api_key_invalid:'Ключ интеграции недействителен',
  actor_unknown:'Пользователь не сопоставлен или неактивен',
  actor_forbidden:'Недостаточно прав',
  tender_not_found:'Тендер или цель не найдены',
  tender_not_active:'Тендер не допускает изменение ВОР',
  project_mismatch:'Источник не принадлежит проекту объекта тендера',
  object_not_enabled:'Живые ВОР на объекте выключены',
  target_version_conflict:'Цель ВОР изменилась — перечитайте список',
  replace_confirmation_required:'ВОР тендера уже связана с другой ВОР EstiMat',
  source_already_linked:'Этот источник уже связан с другой ВОР тендера',
  source_changed:'Содержимое источника изменилось — запросите его снова',
  source_archived:'Архивную или удаляемую ВОР нельзя подключить',
  idempotency_in_progress:'Запрос с этим ключом ещё выполняется',
  source_selection_unknown:'Сохранённый отбор ВОР неизвестен',
  source_not_found:'Источник не найден',
  source_too_large:'Содержимое ВОР превышает допустимый размер',
  idempotency_conflict:'Ключ повтора уже использован для другого запроса',
  rate_limited:'Слишком часто — повторите позже',
  estimat_unavailable:'Не удалось выполнить операцию живой ВОР',
  integration_disabled:'Интеграция EstiMat временно недоступна',
})
export class EstimatIntegrationError extends Error {
  constructor(code,details) {
    if (!Object.hasOwn(MSG,code)) code='estimat_unavailable'
    super(MSG[code])
    this.name='EstimatIntegrationError'
    this.code=code
    this.error=code
    this.status=TENDER_VOR_LINK_REFUSALS[code]
    if (details !== undefined) this.details=details
    if (code==='idempotency_in_progress') this.retryAfter=5
  }
}
const fail=(code,details)=>new EstimatIntegrationError(code,details)
const uuidOf=v=>{
  if (typeof v!=='string'||v.length!==36||!UUID.test(v)) throw fail('invalid_request')
  return v.toLowerCase()
}
const dateOf=v=>{
  if (!(v instanceof Date)&&typeof v!=='string'&&typeof v!=='number') throw fail('invalid_request')
  const d=v instanceof Date?v:new Date(v)
  if (!Number.isFinite(d.getTime())) throw fail('invalid_request')
  return d
}
const stringOrNull=(v,max)=>{
  if (v==null) return null
  if (typeof v!=='string'||v.length>max||v.includes('\u0000')) throw fail('invalid_request')
  return v
}
const versionOf=v=>{
  if (typeof v!=='string'||v.length<1||v.length>200||v.includes('\u0000')) throw fail('invalid_request')
  return v
}
const BODY_KEYS=new Set(['estimatProjectId','estimateId','sourceVorId','sourceContentToken','targetVorId',
  'expectedTargetVersion','replaceConfirmed','name','actorName'])
function normalizeBody(body) {
  if (!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!BODY_KEYS.has(k))) throw fail('invalid_request')
  const targetVorId=body.targetVorId==null?null:uuidOf(body.targetVorId)
  const expectedTargetVersion=body.expectedTargetVersion==null?null:versionOf(body.expectedTargetVersion)
  if (targetVorId!==null&&expectedTargetVersion===null) throw fail('invalid_request')
  if (!isEstimatContentToken(body.sourceContentToken)) throw fail('invalid_request')
  if (body.replaceConfirmed!==undefined&&typeof body.replaceConfirmed!=='boolean') throw fail('invalid_request')
  const name=stringOrNull(body.name,500)?.trim()??null
  if (targetVorId===null&&!name) throw fail('invalid_request')
  return {
    estimatProjectId:uuidOf(body.estimatProjectId),estimateId:uuidOf(body.estimateId),sourceVorId:uuidOf(body.sourceVorId),
    sourceContentToken:body.sourceContentToken,targetVorId,expectedTargetVersion,replaceConfirmed:body.replaceConfirmed===true,
    name,actorName:stringOrNull(body.actorName,1000),
  }
}
const canonical=value=>{
  if (value===null||typeof value!=='object') return JSON.stringify(value)
  if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']'
  return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}'
}
export function fingerprintEstimatRequest({body,actorSub,tenderId}) {
  return createHash('sha256').update(canonical({body:normalizeBody(body),actorSub:uuidOf(actorSub),tenderId:uuidOf(tenderId)}),'utf8').digest('hex')
}

function safeSqlDetails(code,raw) {
  let v
  try { v=JSON.parse(raw) } catch { return undefined }
  if (!v||typeof v!=='object') return undefined
  if (code==='target_version_conflict'&&('currentTargetVersion'in v)
      &&(v.currentTargetVersion===null||typeof v.currentTargetVersion==='string'&&v.currentTargetVersion.length<=200)) {
    return {currentTargetVersion:v.currentTargetVersion}
  }
  if (code==='replace_confirmation_required'&&typeof v.linkId==='string'&&UUID.test(v.linkId)
      &&typeof v.sourceVorId==='string'&&UUID.test(v.sourceVorId)&&Number.isInteger(v.sourceVorNo)
      &&(v.linkedByName===null||typeof v.linkedByName==='string')) {
    return {linkId:v.linkId,sourceVorId:v.sourceVorId,sourceVorNo:v.sourceVorNo,linkedByName:v.linkedByName}
  }
  return undefined
}
function safeError(err,{list=false,maxBytes}={}) {
  if (err instanceof EstimatIntegrationError) return err
  if (err?.code===DB_COMMIT_UNCERTAIN) return Object.assign(fail('estimat_unavailable'),{commitUncertain:true})
  if (ESTIMAT_NO_SCHEMA_CODES.includes(err?.code)||ESTIMAT_NO_SCHEMA_CODES.includes(err?.cause?.code)) {
    return Object.assign(fail('integration_disabled'),{noSchema:true})
  }
  if (dbDeadlineError(err)) return Object.assign(fail(err.code===DB_DEADLINE&&!list?'estimat_unavailable':'integration_disabled'),{dbDeadline:err.code===DB_DEADLINE})
  if (err instanceof EstimatLiveStoreError) {
    if (err.code==='source_mismatch') return fail('project_mismatch')
    if (err.code==='too_large') return fail('source_too_large',{limitBytes:maxBytes})
    return fail('estimat_unavailable')
  }
  if (['EM401','EM403','EM404','EM409','EM422'].includes(err?.code)&&Object.hasOwn(MSG,err.message)) {
    return fail(err.message,safeSqlDetails(err.message,err.detail))
  }
  if (err?.code==='23505') {
    if (err.constraint==='estimat_vor_links_source_open_key') return fail('source_already_linked')
    if (err.constraint==='estimat_vor_links_slot_open_key'||err.constraint==='tender_vor_slots_pkey'
        ||err.constraint==='tender_vor_slots_version_group_id_key') return fail('target_version_conflict')
  }
  // Ошибка SQL, detail запроса и значения из него никогда не уходят HTTP-адаптеру.
  return fail(list?'integration_disabled':'estimat_unavailable')
}

const ORIGIN=value=>{
  try {
    const u=new URL(value)
    return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password&&u.pathname==='/'&&!u.search&&!u.hash?u.origin:null
  } catch { return null }
}
const PAGE=50
const validCursorTime=s=>{
  if (s===null) return true
  if (typeof s!=='string'||s.length>64) return false
  const m=/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,6})?(?:Z|\+00:00)$/.exec(s)
  if (!m||!Number.isFinite(Date.parse(s))) return false
  const d=new Date(s)
  return [d.getUTCFullYear(),d.getUTCMonth()+1,d.getUTCDate(),d.getUTCHours(),d.getUTCMinutes(),d.getUTCSeconds()]
    .every((n,i)=>n===Number(m[i+1]))
}
// Курсор непрозрачен для EstiMat. v:2 хранит вместо текста поиска его отпечаток: длина не зависит
// от q (худший случай — 296 знаков), а прод EstiMat до хотфикса курсора принимает не больше 500.
// Прежний v:1 (весь q внутри) не принимается: это неверный курсор, клиент начинает обход заново.
const cursorQ=q=>createHash('sha256').update(q,'utf8').digest('base64url').slice(0,22)
const CURSOR_KEYS='at,id,objectId,projectId,qh,v'
const cursorOf=(raw,{projectId,q})=>{
  if (raw==null) return {at:null,id:null,objectId:null}
  if (typeof raw!=='string'||raw.length<1||raw.length>4096||!/^[A-Za-z0-9_-]+$/.test(raw)) throw fail('invalid_request')
  let v
  try {
    const buf=Buffer.from(raw,'base64url')
    if (buf.toString('base64url')!==raw) throw Error()
    v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf))
  } catch { throw fail('invalid_request') }
  if (!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!==CURSOR_KEYS||v.v!==2
      ||v.projectId!==projectId||v.qh!==cursorQ(q)||typeof v.id!=='string'||typeof v.objectId!=='string'
      ||!validCursorTime(v.at)) throw fail('invalid_request')
  const id=uuidOf(v.id), objectId=uuidOf(v.objectId)
  if (id!==v.id||objectId!==v.objectId) throw fail('invalid_request')
  return {at:v.at,id,objectId}
}
const nextCursor=(t,projectId,q,objectId)=>Buffer.from(JSON.stringify({v:2,projectId,qh:cursorQ(q),objectId,at:t.createdAt,id:t.tenderId}),'utf8').toString('base64url')

const KEY_LOCK=`select id from osp_private.api_keys where id=$1 and source='portal' and scopes=array['estimat']::text[]
  and revoked_at is null and deleted_at is null and (expires_on is null or expires_on>=($2::timestamptz at time zone 'Europe/Moscow')::date)
  for share`
const CLAIM_FIELDS=`api_key_id as "apiKeyId",idempotency_key as "idempotencyKey",request_sha256 as "requestSha256",
  route,status,claimed_until::text as lease,http_status as "httpStatus",response as body`
const CLAIM_MATCH=`api_key_id=$1 and idempotency_key=$2 and status='in_progress' and claimed_until=$3::timestamptz
  and request_sha256=$4 and route=$5`
const preflightArgs=(t,b)=>[t,b.estimatProjectId,b.estimateId,b.sourceVorId,b.targetVorId,b.expectedTargetVersion,b.replaceConfirmed]
const PREFLIGHT='select osp_private.estimat_inbound_preflight($1,$2,$3,$4,$5,$6,$7) as r'
const claimOf=c=>{
  if (!c||c.kind!=='claimed'||typeof c.requestSha256!=='string'||c.requestSha256.length!==64||!SHA.test(c.requestSha256)
      ||c.route!==ESTIMAT_LINK_ROUTE||typeof c.lease!=='string'||c.lease.length>100||!Number.isFinite(Date.parse(c.lease))) throw fail('invalid_request')
  return {...c,apiKeyId:uuidOf(c.apiKeyId),idempotencyKey:uuidOf(c.idempotencyKey)}
}
const claimArgs=c=>[c.apiKeyId,c.idempotencyKey,c.lease,c.requestSha256,c.route]
const replayOf=row=>{
  const b=row.body
  if (![200,201].includes(row.httpStatus)||!b||Object.keys(b).sort().join(',')!=='actuality,linkId,replaced,sourceContentToken,status,targetVersion,targetVorId,url'
      ||b.status!=='linked'||!ACTUALITIES.has(b.actuality)||!isEstimatContentToken(b.sourceContentToken)
      ||typeof b.targetVersion!=='string'||typeof b.url!=='string') throw fail('estimat_unavailable')
  uuidOf(b.linkId); uuidOf(b.targetVorId)
  if (b.replaced!==null) { if (!b.replaced||Object.keys(b.replaced).sort().join(',')!=='linkId,sourceVorId') throw fail('estimat_unavailable')
    uuidOf(b.replaced.linkId); uuidOf(b.replaced.sourceVorId) }
  return {kind:'replay',apiKeyId:uuidOf(row.apiKeyId),httpStatus:row.httpStatus,body:b}
}

export function createEstimatIntegrationStore({db,liveStore,now=Date.now,publicOrigin,isReadOnly=()=>true,
  intervalSec=300,maxBytes=32*1024*1024}) {
  if (!db||!liveStore||typeof now!=='function'||typeof isReadOnly!=='function') throw fail('invalid_request')
  if (!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>64*1024*1024
      ||!Number.isInteger(intervalSec)||intervalSec<60||intervalSec>1800) throw fail('invalid_request')
  const maxPayload=maxBytes+65536
  const origin=ORIGIN(publicOrigin)
  const at=()=>dateOf(now())
  const blocked=signal=>{ try { return signal?.aborted||isReadOnly() } catch { return true } }
  const writable=(signal,canStart)=>{ if (blocked(signal)||(canStart&&!canStart())) throw fail('integration_disabled') }
  const url=(t,s=null)=>{
    if (!origin) throw fail('integration_disabled')
    return origin+'/tenders/'+t+(s===null?'':'?tab=package#vor-'+s)
  }
  const lockKey=async(tx,key)=>{
    if (!(await tx.query(KEY_LOCK,[key,at()])).rowCount) throw fail('api_key_invalid')
  }
  const guarded=async(fn,list=false)=>{ try { return await fn() } catch(err) { throw safeError(err,{list,maxBytes}) } }
  const preflight=(tx,t,b)=>tx.query(PREFLIGHT,preflightArgs(t,b)).then(r=>r.rows[0].r)
  const finalPermissions=async(tx,t,b)=>{
    // Непосредственно перед done повторно проверяем действительные права и
    // охват (роль удерживает identity-модуль, но права разделов меняются отдельно).
    await tx.mark('user')
    await tx.query("select osp_private.estimat_inbound_require('edit')")
    await tx.query("select osp_private.estimat_tender_require($1,'edit',$2)",[t,b.estimatProjectId])
    await tx.mark('internal')
  }
  const actor=async tx=>{
    const r=(await tx.query(`select auth.uid() as id,role,nullif(btrim(full_name),'') as name from public.user_roles
      where user_id=auth.uid() and is_approved and not is_blocked and counterparty_id is null and role<>'contractor'`)).rows[0]
    if (!r) throw fail('actor_unknown')
    return r
  }
  const lockTarget=async(tx,t,target)=>{
    if (target===null) return
    const slot=await tx.query('select id from osp_private.tender_vor_slots where id=$1 and tender_id=$2 for update',[target,t])
    if (!slot.rowCount) await tx.query(`select id from public.s3_documents where owner_type='tender' and owner_id=$1
      and doc_category in ('vor_statement','vor') and (id=$2 or version_group_id=$2) order by id for update`,[t,target])
  }
  // Журнал тендера публичного контура следует текущему объекту при переносе.
  // Не кладём в него идентификаторы исторического проекта/слота/связи и трассировку:
  // их хранит закрытая история с двойным охватом. Здесь — только действие и настоящий actor.
  const audit=(tx,{tenderId,user,kind})=>tx.query(`insert into public.tender_audit_log
    (tender_id,event_type,old_value,new_value,description,changed_by_name,changed_by_role)
    values($1,$2,null,null,$3,$4,$5)`,[tenderId,kind,
    kind==='estimat_vor_unlinked'?'Живая ВОР EstiMat отвязана':kind==='estimat_vor_replaced'?'Источник живой ВОР EstiMat заменён':'Подключена живая ВОР EstiMat',
    user.name??'Пользователь',user.role])
  const finish=async(tx,c,result,signal,canStart)=>{
    writable(signal,canStart)
    const res=await tx.query(`update osp_private.integration_requests set status='done',claimed_until=null,http_status=$6,response=$7::jsonb,
      expires_at=greatest(expires_at,$8::timestamptz+interval '24 hours')
      where ${CLAIM_MATCH} and claimed_until>$8`,[...claimArgs(c),result.httpStatus,JSON.stringify(result.body),at()])
    if (res.rowCount!==1) throw fail('idempotency_in_progress')
    writable(signal,canStart) // барьер мог измениться во время последней SQL-команды, до COMMIT
    return result
  }
  // При конкурирующем опросе upsert(false) уже удерживает ряд источника. Не выдаём
  // ложный source_changed, если новый проверенный снимок всё ещё имеет ожидаемый токен.
  // Выбираем только эту тройку; передача bytea строго ограничена SQL, как в readLink Э5.
  async function winningSnapshot(tx,b,signal) {
    const row=(await tx.query(`select status,force_full,content_token as "contentToken",price_token as "priceToken",
      hash_schema_version as "hashSchemaVersion",current_revision_id as "currentRevisionId",name,archived,
      deletion_marked as "deletionMarked",ok_at as "okAt",payload is not null as "hasPayload",
      case when octet_length(payload)<=$4::integer then payload else null end as payload,
      octet_length(payload) as "payloadLength",payload_sha256 as "payloadSha256"
      from osp_private.estimat_live_sources where source_vor_id=$1 and project_id=$2 and estimate_id=$3 for update`,
    [b.sourceVorId,b.estimatProjectId,b.estimateId,maxPayload])).rows[0]
    writable(signal)
    if (row?.status==='not_found') throw fail('source_not_found')
    if (row?.status==='selection_unknown') throw fail('source_selection_unknown')
    if (!row||row.status!=='ok'||row.force_full||row.payloadLength>maxPayload
        ||!estimatActuality(row,null,{now:at(),intervalSec}).fresh) throw fail('estimat_unavailable')
    let data
    try { data=await decodeEstimatContent(row.payload,row.payloadSha256,maxBytes) }
    catch { writable(signal); throw fail('estimat_unavailable') }
    writable(signal)
    if (data.vorId.toLowerCase()!==b.sourceVorId||data.projectId.toLowerCase()!==b.estimatProjectId
        ||data.estimateId.toLowerCase()!==b.estimateId||data.contentToken!==row.contentToken||data.priceToken!==row.priceToken
        ||data.hashSchemaVersion!==row.hashSchemaVersion||data.name!==row.name||data.archived!==row.archived
        ||data.deletionMarked!==row.deletionMarked||!Number.isInteger(data.vorNo)||data.vorNo<1
        ||(data.currentRevision?.id.toLowerCase()??null)!==(row.currentRevisionId?.toLowerCase()??null)) throw fail('estimat_unavailable')
    if (data.archived||data.deletionMarked) throw fail('source_archived')
    if (data.contentToken!==b.sourceContentToken) throw fail('source_changed',{contentToken:data.contentToken})
    return {data,okAt:row.okAt}
  }

  return {
    async listTenders(who,{estimatProjectId,q='',cursor=null}={}, {dbOptions,verifyActor}={}) {
      return guarded(async()=>{
        const projectId=uuidOf(estimatProjectId)
        if (typeof q!=='string'||q.length>300||q.includes('\u0000')) throw fail('invalid_request')
        q=q.trim()
        const c=cursorOf(cursor,{projectId,q})
        const raw=await db.read(who,async tx=>{
          await verifyActor?.(tx)
          return (await tx.query('select osp_private.estimat_inbound_list($1,$2,$3,$4,$5) as r',[projectId,q,c.at,c.id,c.objectId])).rows[0].r
        }, verifyActor?{...dbOptions,repeatableRead:true}:dbOptions)
        // Без миграции 20270417 подразделений в ответе нет совсем: по отсутствию divisions EstiMat прячет фильтр.
        const hasDivision=raw.hasDivision===true
        const items=raw.items.slice(0,PAGE).map(t=>{
          const statusCode=STATUS_CODE[t.status]
          const label=statusCode==='procedure'?'Идёт тендерная процедура':shownMainTenderStatus(t.status,t.department)
          return {tenderId:t.tenderId,number:t.number,name:t.name,status:{code:statusCode,label},type:'main',
            ...(hasDivision?{division:t.division??null}:{}),
            url:url(t.tenderId),canAttach:t.canAttach,canCreateVor:t.canAttach,
            vors:t.vors.map(v=>({targetVorId:v.targetVorId,name:v.name,kind:v.link?'linked':'manual',
              canAttach:t.canAttach,targetVersion:v.targetVersion,link:v.link,
              actuality:v.link?estimatActuality(v.source,v.link.releasedToken,{now:at(),intervalSec}).actuality:null}))}
        })
        return {binding:raw.binding,...(hasDivision?{divisions:DIVISIONS}:{}),items,nextCursor:raw.items.length>PAGE?nextCursor(raw.items[PAGE-1],projectId,q,raw.binding.objectId):null}
      },true)
    },
    async preflightAttach(who,tenderId,body,{dbOptions,verifyActor}={}) {
      return guarded(()=>db.read(who,async tx=>{await verifyActor?.(tx);return preflight(tx,uuidOf(tenderId),normalizeBody(body))},
        verifyActor?{...dbOptions,repeatableRead:true}:dbOptions))
    },
    async claimRequest({apiKeyId,idempotencyKey,requestSha256,route,correlationId,signal,canStart,dbOptions}) {
      return guarded(async()=>{
        const key=uuidOf(apiKeyId), idem=uuidOf(idempotencyKey), corr=uuidOf(correlationId)
        if (typeof requestSha256!=='string'||requestSha256.length!==64||!SHA.test(requestSha256)||route!==ESTIMAT_LINK_ROUTE) throw fail('invalid_request')
        writable(signal,canStart)
        return db.write(null,async tx=>{
          writable(signal,canStart)
          await lockKey(tx,key)
          writable(signal,canStart)
          const start=at()
          const inserted=(await tx.query(`insert into osp_private.integration_requests
            (api_key_id,idempotency_key,route,request_sha256,correlation_id,created_at,claimed_until,expires_at)
            values($1,$2,$3,$4,$5,$6,$6::timestamptz+interval '60 seconds',$6::timestamptz+interval '24 hours')
            on conflict(api_key_id,idempotency_key) do nothing returning ${CLAIM_FIELDS}`,[key,idem,route,requestSha256,corr,start])).rows[0]
          if (inserted) { writable(signal,canStart); return {kind:'claimed',apiKeyId:key,idempotencyKey:idem,requestSha256,route,lease:inserted.lease} }
          const existing=(await tx.query(`select ${CLAIM_FIELDS},claimed_until>$3 as leased from osp_private.integration_requests
            where api_key_id=$1 and idempotency_key=$2 for update`,[key,idem,at()])).rows[0]
          writable(signal,canStart)
          if (!existing) throw fail('idempotency_in_progress')
          if (existing.requestSha256!==requestSha256||existing.route!==route) throw fail('idempotency_conflict')
          if (existing.status==='done') return replayOf(existing)
          if (existing.leased) throw fail('idempotency_in_progress')
          writable(signal,canStart)
          const takeover=(await tx.query(`update osp_private.integration_requests set claimed_until=$3::timestamptz+interval '60 seconds',
            expires_at=greatest(expires_at,$3::timestamptz+interval '24 hours') where api_key_id=$1 and idempotency_key=$2
            and status='in_progress' and claimed_until<=$3 returning claimed_until::text as lease`,[key,idem,at()])).rows[0]
          if (!takeover) throw fail('idempotency_in_progress')
          writable(signal,canStart)
          return {kind:'claimed',apiKeyId:key,idempotencyKey:idem,requestSha256,route,lease:takeover.lease}
        },dbOptions)
      })
    },
    // Обязателен перед выдачей сохранённого HTTP-ответа; в частности, scope мог измениться
    // после первого запроса. Не требуем текущей версии/статуса/edit — это не новая запись.
    async authorizeReplay(who,tenderId,replay,{dbOptions,verifyActor}={}) {
      return guarded(async()=>{
        const t=uuidOf(tenderId)
        if (replay?.kind!=='replay') throw fail('invalid_request')
        const r=replayOf(replay)
        // В ответе замены два исторических идентификатора. После переназначения тендера
        // новый объект может быть доступен, а прежний — уже нет; оба охвата в одном снимке.
        await db.read(who,async tx=>{
          await verifyActor?.(tx)
          return tx.query('select osp_private.estimat_inbound_replay_authorize($1,$2,$3,$4,$5)',
            [r.apiKeyId,t,r.body.linkId,r.body.replaced?.linkId??null,at()])
        },verifyActor?{...dbOptions,repeatableRead:true}:dbOptions)
        return {httpStatus:r.httpStatus,body:r.body}
      })
    },
    // Только при потере ACK финального COMMIT. Ни новой аренды, ни DML:
    // точный прежний отпечаток, key, identity и оба охвата в одном снимке.
    async resolveCommitted(who,tenderId,claim,{dbOptions,verifyActor}={}) {
      return guarded(async()=>{
        const t=uuidOf(tenderId),c=claimOf(claim)
        if(typeof verifyActor!=='function')throw fail('actor_unknown')
        return db.read(who,async tx=>{
          await verifyActor(tx)
          await tx.mark('internal')
          const row=(await tx.query(`select ${CLAIM_FIELDS} from osp_private.integration_requests
            where api_key_id=$1 and idempotency_key=$2 and request_sha256=$3 and route=$4 and status='done'`,
            [c.apiKeyId,c.idempotencyKey,c.requestSha256,c.route])).rows[0]
          await tx.mark('user')
          if(!row)return null
          const r=replayOf(row)
          await tx.query('select osp_private.estimat_inbound_replay_authorize($1,$2,$3,$4,$5)',
            [r.apiKeyId,t,r.body.linkId,r.body.replaced?.linkId??null,at()])
          return {httpStatus:r.httpStatus,body:r.body}
        },{...dbOptions,repeatableRead:true})
      })
    },
    async releaseClaim(claim,{dbOptions}={}) {
      return guarded(async()=>{
        const c=claimOf(claim)
        if (blocked()) return false
        return db.write(null,async tx=>{
          if (blocked()) return false
          const res=await tx.query(`delete from osp_private.integration_requests where ${CLAIM_MATCH}`,claimArgs(c))
          writable()
          return res.rowCount===1
        },dbOptions)
      })
    },
    async cleanupRequests({limit=100}={}) {
      return guarded(async()=>{
        if (!Number.isInteger(limit)||limit<1) throw fail('invalid_request')
        if (blocked()) return 0
        return db.write(null,async tx=>{
          if (blocked()) return 0
          const res=await tx.query(`with expired as (
            select api_key_id,idempotency_key from osp_private.integration_requests
            where expires_at<=clock_timestamp() and (status='done' or claimed_until<=clock_timestamp())
            order by expires_at,api_key_id,idempotency_key limit $1 for update skip locked)
            delete from osp_private.integration_requests r using expired e
            where r.api_key_id=e.api_key_id and r.idempotency_key=e.idempotency_key`,[Math.min(limit,500)])
          writable()
          return res.rowCount
        })
      })
    },
    // Ошибка откатывает всё; caller вызывает releaseClaim отдельно также при сетевом/предварительном отказе.
    // Передача claim не даёт прав: сверяем тело+sub+тендер, действующий ключ, lease, реальный who.
    async attachLink(who,tenderId,body,{data,etag,checkedAt,apiKeyId,claim,correlationId,actorSub,signal,canStart,dbOptions,verifyActor}={}) {
      return guarded(async()=>{
        const t=uuidOf(tenderId), b=normalizeBody(body), c=claimOf(claim), key=uuidOf(apiKeyId), corr=uuidOf(correlationId)
        if (typeof who?.userId!=='string'||who.userId.length!==36||!UUID.test(who.userId)) throw fail('actor_unknown')
        if (c.apiKeyId!==key||c.requestSha256!==fingerprintEstimatRequest({body:b,actorSub,tenderId:t})) throw fail('idempotency_conflict')
        const started=dateOf(checkedAt)
        try { validateVorContent({data}) } catch { throw fail('estimat_unavailable') }
        if (data.projectId.toLowerCase()!==b.estimatProjectId||data.estimateId.toLowerCase()!==b.estimateId
            ||data.vorId.toLowerCase()!==b.sourceVorId) throw fail('project_mismatch')
        if (data.contentToken!==b.sourceContentToken) throw fail('source_changed',{contentToken:data.contentToken})
        if (data.archived||data.deletionMarked) throw fail('source_archived')
        if (!Number.isInteger(data.vorNo)||data.vorNo<1) throw fail('estimat_unavailable')
        writable(signal,canStart)
        return db.write(who,async tx=>{
          writable(signal,canStart)
          // Точный issuer/sub подтверждается и удерживается модулем identity
          // в этой же транзакции. При снятой/переназначенной связи записи нет.
          await verifyActor?.(tx)
          writable(signal,canStart)
          // Ключ → строка идемпотентности → advisory объекта → тендер → слот/файл → источник.
          await tx.mark('internal')
          await lockKey(tx,key)
          const leased=await tx.query(`select 1 from osp_private.integration_requests where ${CLAIM_MATCH}
            and claimed_until>$6 for update`,[...claimArgs(c),at()])
          if (!leased.rowCount) throw fail('idempotency_in_progress')
          await tx.mark('user')
          await tx.query("select osp_private.estimat_inbound_require('edit')")
          const object=(await tx.query("select osp_private.estimat_tender_require($1,'edit',$2) as id",[t,b.estimatProjectId])).rows[0].id
          await tx.mark('internal')
          await lockTarget(tx,t,b.targetVorId)
          await tx.mark('user')
          const target=await preflight(tx,t,b)
          await tx.mark('internal')
          const user=await actor(tx)
          writable(signal,canStart)
          // Сначала кэш, затем ссылка (FK по тройке). При опоздавшей проверке не строим
          // начальный базис из старого снимка; даже одинаковые contentToken могут иметь разные цены/шапку.
          let confirmedAt=started
          if (!await liveStore.writeContent(tx,data,{etag,checkedAt:started,intervalSec,signal})) {
            writable(signal,canStart)
            // Не держим проекцию проигравшего DTO и не переписываем новый снимок.
            data=null
            const winner=await winningSnapshot(tx,b,signal)
            data=winner.data
            confirmedAt=winner.okAt
          }
          writable(signal,canStart)
          let slotId=target.targetVorId??randomUUID()
          const old=target.openLink
          // Повтор новой команды на уже связанный тот же источник — 200 без изменения истории,
          // версии или базисов. Актуальность относительно прежнего выпуска, не not_released по умолчанию.
          if (target.sameSource) {
            const result={httpStatus:200,body:{linkId:old.linkId,targetVorId:slotId,targetVersion:target.targetVersion,
              sourceContentToken:data.contentToken,status:'linked',
              actuality:estimatActuality({status:'ok',hasPayload:true,contentToken:data.contentToken,okAt:confirmedAt,intervalMultiplier:1},
                old.releasedToken,{now:at(),intervalSec}).actuality,replaced:null,url:url(t,slotId)}}
            await lockKey(tx,key)
            await finalPermissions(tx,t,b)
            writable(signal,canStart)
            return finish(tx,c,result,signal,canStart)
          }
          if (target.targetVorId===null) {
            await tx.query(`insert into osp_private.tender_vor_slots(id,tender_id,name,created_via,created_by)
              values($1,$2,$3,'estimat',$4)`,[slotId,t,b.name,user.id])
          } else if (target.manualFileId!==null) {
            // Оригинальный id одиночной книги становится группой версий; существующую группу не меняем.
            // При гонке с обычной загрузкой повторная выборка должна всё ещё давать эту линию.
            if (target.manualGroupId===null) {
              let updated
              try {
                updated=await tx.query(`update public.s3_documents d set version_group_id=d.id
                  where d.id=$1 and d.owner_type='tender' and d.owner_id=$2 and d.version_group_id is null
                  and exists(select 1 from osp_private.estimat_inbound_manual_vors($2) m where m.target_id=$3 and m.file_id=d.id)`,
                [target.manualFileId,t,slotId])
              } catch (err) { if (err?.code==='23514') throw fail('target_version_conflict'); throw err }
              if (!updated.rowCount) throw fail('target_version_conflict')
            }
            const inserted=await tx.query(`insert into osp_private.tender_vor_slots(id,tender_id,name,version_group_id,created_via,created_by)
              select m.target_id,$2,m.name,m.group_id,'estimat',$3 from osp_private.estimat_inbound_manual_vors($2) m
              where m.target_id=$1 and m.group_id=$1`,[slotId,t,user.id])
            if (!inserted.rowCount) throw fail('target_version_conflict')
          }
          if (old) {
            const ended=await tx.query(`update osp_private.estimat_vor_links set state='ended',end_reason='replaced',ended_at=now(),ended_by=$2
              where id=$1 and state<>'ended'`,[old.linkId,user.id])
            if (!ended.rowCount) throw fail('target_version_conflict')
          }
          writable(signal,canStart)
          const basis=buildEstimatBasis(data)
          const linkId=randomUUID(), basisId=randomUUID()
          const sourceName=data.name.trim().slice(0,1000)||'ВОР № '+data.vorNo
          await tx.query(`insert into osp_private.estimat_vor_links(id,slot_id,tender_id,object_id,project_id,estimate_id,source_vor_id,
            source_vor_no,source_name,linked_by,linked_by_name,linked_via,api_key_id,correlation_id)
            values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'estimat',$12,$13)`,
          [linkId,slotId,t,object,b.estimatProjectId,b.estimateId,b.sourceVorId,data.vorNo,sourceName,user.id,user.name,key,corr])
          await tx.query(`insert into osp_private.estimat_vor_bases(id,link_id,kind,content_token,price_token,hash_schema_version,
            source_name,source_archived,source_deletion_marked,filters,rows,reviewed_by)
            values($1,$2,'start',$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11)`,
          [basisId,linkId,basis.contentToken,basis.priceToken,basis.hashSchemaVersion,basis.sourceName,basis.sourceArchived,
            basis.sourceDeletionMarked,JSON.stringify(basis.filters),JSON.stringify(basis.rows),user.id])
          await tx.query('update osp_private.estimat_vor_links set start_basis_id=$2,ack_basis_id=$2 where id=$1',[linkId,basisId])
          const version=(await tx.query('update osp_private.tender_vor_slots set row_version=row_version+1 where id=$1 returning row_version::text as version',[slotId])).rows[0].version
          await audit(tx,{tenderId:t,user,kind:old?'estimat_vor_replaced':'estimat_vor_linked'})
          await lockKey(tx,key)
          await finalPermissions(tx,t,b)
          writable(signal,canStart)
          return finish(tx,c,{httpStatus:old?200:201,body:{linkId,targetVorId:slotId,targetVersion:version,
            sourceContentToken:data.contentToken,status:'linked',actuality:'not_released',
            replaced:old?{linkId:old.linkId,sourceVorId:old.sourceVorId}:null,url:url(t,slotId)}},signal,canStart)
        },dbOptions)
      })
    },
    async unlink(who,linkId,{expectedTargetVersion,correlationId,signal,canStart,dbOptions}={}) {
      return guarded(async()=>{
        const l=uuidOf(linkId), expected=versionOf(expectedTargetVersion)
        uuidOf(correlationId)
        writable(signal,canStart)
        return db.write(who,async tx=>{
          writable(signal,canStart)
          const context=()=>tx.query('select osp_private.estimat_inbound_unlink_context($1) as r',[l]).then(r=>r.rows[0].r)
          const first=await context()
          await tx.query("select osp_private.estimat_tender_require($1,'edit',null)",[first.tenderId])
          await tx.mark('internal')
          await tx.query('select id from osp_private.tender_vor_slots where id=$1 and tender_id=$2 for update',[first.slotId,first.tenderId])
          await tx.query('select id from osp_private.estimat_vor_links where id=$1 and slot_id=$2 for update',[l,first.slotId])
          await tx.mark('user')
          const current=await context()
          if (current.state==='ended'||current.targetVersion!==expected) throw fail('target_version_conflict',{currentTargetVersion:current.targetVersion})
          await tx.mark('internal')
          const user=await actor(tx)
          writable(signal,canStart)
          await tx.query("update osp_private.estimat_vor_links set state='ended',end_reason='unlinked',ended_at=now(),ended_by=$2 where id=$1",[l,user.id])
          const version=(await tx.query('update osp_private.tender_vor_slots set row_version=row_version+1 where id=$1 returning row_version::text as version',[current.slotId])).rows[0].version
          const result={linkId:l,targetVorId:current.slotId,targetVersion:version,state:'ended',endReason:'unlinked'}
          await audit(tx,{tenderId:current.tenderId,user,kind:'estimat_vor_unlinked'})
          writable(signal,canStart)
          return result
        },dbOptions)
      })
    },
  }
}
