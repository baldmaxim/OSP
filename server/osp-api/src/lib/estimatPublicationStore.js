// Э8а. Явная публикация неизменяемой книги и отдельная загрузка её
// базиса во вкладку ВОР. Внешнее S3-копирование — между короткими
// транзакциями; обычный документ (и факт КП) появляется только при COMMIT.
import { createHash, randomUUID } from 'node:crypto'
import { CopyObjectCommand, DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { sanitizeFileName } from './files.js'
import { DB_COMMIT_UNCERTAIN, dbDeadlineError } from './db.js'
import { ESTIMAT_NO_SCHEMA_CODES } from './estimatCapability.js'

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA=/^[0-9a-f]{64}$/
const SAFE_NAME=/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$/
const HOUR=3600_000,DAY=24*HOUR,LEASE=10*60_000,S3_MS=90_000
const MIME='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const PUBLICATION_ERRORS=new Set(['empty','too_large','too_many','bid_position_limits'])
const ERRORS={
  invalid_request:[400,'Неверные параметры действия'],
  forbidden:[403,'Недостаточно прав'],
  actor_forbidden:[403,'Недостаточно прав'],
  release_not_found:[404,'Готовый выпуск не найден'],
  tender_not_found:[404,'Тендер не найден'],
  tender_not_active:[409,'Тендер не допускает изменение ВОР'],
  project_mismatch:[409,'Связь не соответствует действующему проекту'],
  object_not_enabled:[409,'Живые ВОР на объекте выключены'],
  release_not_current:[409,'Выберите последний готовый выпуск действующей связи'],
  target_version_conflict:[409,'Слот или текущий файл изменился — обновите страницу'],
  publication_incompatible:[409,'Эта книга остаётся в архиве и не может быть опубликована участникам'],
  estimate_name_conflict:[409,'Выберите свободное имя сметы или явно укажите существующую смету'],
  estimate_version_conflict:[409,'Состав вкладки ВОР изменился — обновите страницу'],
  estimate_unsupported:[422,'Состав нельзя перенести во вкладку ВОР без искажения'],
  integration_disabled:[503,'Изменения живых ВОР временно выключены'],
  storage_unavailable:[503,'Не удалось проверить или скопировать книгу'],
  publication_unavailable:[503,'Не удалось завершить действие с выпуском'],
}
export class EstimatPublicationError extends Error {
  constructor(code,details) {
    if(!Object.hasOwn(ERRORS,code))code='publication_unavailable'
    super(ERRORS[code][1]);this.name='EstimatPublicationError'
    this.code=code;this.error=code;this.status=ERRORS[code][0]
    if(details!==undefined)this.details=details
  }
}
const fail=(code,details)=>new EstimatPublicationError(code,details)
const uuid=v=>{if(typeof v!=='string'||v.length!==36||!UUID.test(v))throw fail('invalid_request');return v.toLowerCase()}
const version=v=>{if(typeof v!=='string'||!/^[1-9][0-9]{0,9}$/.test(v))throw fail('invalid_request');return v}
const date=v=>{if(v==null||!Number.isFinite(new Date(v).getTime()))throw fail('publication_unavailable');return new Date(v)}
const etag=v=>typeof v==='string'&&v.length>=3&&v.length<=200&&!v.includes('\u0000')&&/^"[^"\r\n]+"$/.test(v)
const releaseKey=(t,s,r)=>'estimat-releases/'+uuid(t)+'/'+uuid(s)+'/'+uuid(r)+'.xlsx'
const normalKey=(t,d,name)=>{
  if(typeof name!=='string'||!SAFE_NAME.test(name))throw fail('storage_unavailable')
  return 'tenders/'+uuid(t)+'/'+uuid(d)+'-'+name
}
// Снабжение при отсутствии прежней связи использует имя файла как имя
// списка. Одинаковое «ВОР — выпуск 1» двух слотов пропустило бы один список.
// Имя линии стабильно для всех выпусков, даже при одинаковых подписях
// слотов; наружу не включаем идентификаторы проекта/источника или raw id.
// Метка — 8 знаков хеша слота: различает слоты тендера с одинаковой подписью
// (линию следующих публикаций снабжение узнаёт по группе версий, не по имени).
// «ВОР» не дублируется, если подпись слота уже начинается с него (2026-12-18).
function publicationFileName(c) {
  const mark=createHash('sha256').update(uuid(c.slotId)).digest('hex').slice(0,8)
  const label=Array.from(String(c.slotName||'ВОР').replace(/[\\/<>:"|?*\r\n\t]/g,' ').trim()).slice(0,80)
  let fileName
  do {
    const title=label.join('').trim()||'слот'
    fileName=(/^ВОР(?![А-Яа-яЁё])/i.test(title)?'':'ВОР ')+title+' — '+mark+'.xlsx'
    if(sanitizeFileName(fileName).endsWith('.xlsx'))return fileName
    label.pop()
  }while(label.length)
  return 'ВОР — '+mark+'.xlsx'
}
function validReleaseKey(key) {
  const m=typeof key==='string'&&/^estimat-releases\/([^/]+)\/([^/]+)\/([^/]+)\.xlsx$/.exec(key)
  if(!m||releaseKey(m[1],m[2],m[3])!==key)throw fail('storage_unavailable')
  return key
}
function validNormalKey(key) {
  const m=typeof key==='string'&&/^tenders\/([^/]+)\/([0-9a-f-]{36})-([^/]+)$/.exec(key)
  if(!m||normalKey(m[1],m[2],m[3])!==key)throw fail('storage_unavailable')
  return key
}
function safeError(err) {
  if(err instanceof EstimatPublicationError)return err
  if(err?.code===DB_COMMIT_UNCERTAIN)return Object.assign(fail('publication_unavailable'),{commitUncertain:true})
  if(dbDeadlineError(err))return fail('integration_disabled')
  if(ESTIMAT_NO_SCHEMA_CODES.includes(err?.code)||ESTIMAT_NO_SCHEMA_CODES.includes(err?.cause?.code))return Object.assign(fail('integration_disabled'),{noSchema:true})
  if(['EM403','EM404','EM409','EM422'].includes(err?.code)&&Object.hasOwn(ERRORS,err.message)) {
    let details
    try{
      const d=JSON.parse(err.detail)
      if(err.message==='target_version_conflict'&&typeof d.currentTargetVersion==='string'&&/^[1-9][0-9]{0,9}$/.test(d.currentTargetVersion))
        details={currentTargetVersion:d.currentTargetVersion}
      if(err.message==='publication_incompatible'&&PUBLICATION_ERRORS.has(d.publicationError))details={publicationError:d.publicationError}
    }catch{/* безопасный отказ без произвольных деталей БД */}
    return fail(err.message,details)
  }
  if(err?.code==='40001')return fail('estimate_version_conflict')
  if(err?.code==='42501')return fail('actor_forbidden')
  if(err?.code==='P0002')return fail('tender_not_found')
  if(err?.code==='23505'&&err.constraint==='estimat_slot_estimate_name_key')return fail('estimate_name_conflict')
  if(err?.code==='22003'||err?.code==='22001')return fail('estimate_unsupported')
  return fail('publication_unavailable')
}

// Обычный S3-клиент службы; ни одного нового публичного ACL/маршрута.
// HEAD источника и If-Match защищают от подмены между проверкой и копией.
export function createEstimatPublicationStorage({s3,bucket}) {
  if(!s3||!bucket)throw fail('storage_unavailable')
  const opts=signal=>({abortSignal:signal})
  return {
    async head({key,signal}) {
      const k=key.startsWith('estimat-releases/')?validReleaseKey(key):validNormalKey(key)
      const h=await s3.send(new HeadObjectCommand({Bucket:bucket,Key:k}),opts(signal))
      return {size:h.ContentLength,sha256:h.Metadata?.sha256,etag:h.ETag}
    },
    async copy({sourceKey,key,sourceEtag,signal}) {
      if(!etag(sourceEtag))throw fail('storage_unavailable')
      const source=encodeURIComponent(bucket)+'/'+validReleaseKey(sourceKey).split('/').map(encodeURIComponent).join('/')
      await s3.send(new CopyObjectCommand({Bucket:bucket,Key:validNormalKey(key),CopySource:source,
        CopySourceIfMatch:sourceEtag,MetadataDirective:'COPY'}),opts(signal))
    },
    async delete({key,signal}) {
      await s3.send(new DeleteObjectCommand({Bucket:bucket,Key:validNormalKey(key)}),opts(signal))
    },
  }
}

export function createEstimatPublicationStore({db,storage,now=Date.now,isReadOnly=()=>true,abortSignal}={}) {
  if(!db||!storage||typeof now!=='function'||typeof isReadOnly!=='function')throw fail('invalid_request')
  const at=()=>date(now())
  const future=ms=>new Date(at().getTime()+ms)
  const blocked=signal=>{try{return Boolean(signal?.aborted||abortSignal?.aborted||isReadOnly())}catch{return true}}
  const remaining=deadlineAt=>deadlineAt===undefined?Infinity:deadlineAt-performance.now()
  const writable=(signal,deadlineAt)=>{if(blocked(signal)||remaining(deadlineAt)<=0)throw fail('integration_disabled')}
  const readOpts=(signal,deadlineAt)=>({signal,deadlineAt})
  const writeOpts=(signal,deadlineAt,reportCommitUncertain=false)=>({signal,deadlineAt,reportCommitUncertain,
    canStart:()=>{writable(signal,deadlineAt);return true}})
  const guarded=async fn=>{try{return await fn()}catch(err){throw safeError(err)}}
  const signalOf=(signal,timeout)=>AbortSignal.any([...(signal?[signal]:[]),...(abortSignal?[abortSignal]:[]),
    ...(timeout!==undefined?[AbortSignal.timeout(timeout)]:[])])
  async function storageCall(fn,signal,deadlineAt) {
    writable(signal,deadlineAt)
    const combined=signalOf(signal,Math.min(S3_MS,Math.max(1,Math.ceil(remaining(deadlineAt)))))
    // COPY не выделяет память книги в Node. При потере ответа S3 не ждём
    // сверх срока: долговечная запись уборки защищает от поздней копии.
    let detach
    const work=Promise.resolve().then(()=>{if(combined.aborted)throw fail('storage_unavailable');return fn(combined)})
    const cancelled=new Promise((_,reject)=>{
      const abort=()=>reject(fail('storage_unavailable'))
      detach=()=>combined.removeEventListener('abort',abort)
      if(combined.aborted)abort();else combined.addEventListener('abort',abort,{once:true})
    })
    try{
      const v=await Promise.race([work,cancelled])
      if(combined.aborted)throw fail('storage_unavailable')
      writable(signal,deadlineAt);return v
    }catch{writable(signal,deadlineAt);throw fail('storage_unavailable')}
    finally{detach?.()}
  }
  async function lock(tx,releaseId,targetVersion,kind,signal) {
    writable(signal)
    const c=(await tx.query('select osp_private.estimat_publication_lock($1,$2,$3) as r',[releaseId,targetVersion,kind])).rows[0]?.r
    writable(signal)
    if(!c||c.releaseId!==releaseId||c.targetVersion!==targetVersion)throw fail('release_not_current')
    return c
  }
  const checkedBook=c=>{
    if(!SHA.test(c.fileSha256)||!Number.isSafeInteger(c.fileSize)||c.fileSize<1||c.fileSize>30*1024*1024
      ||!Number.isInteger(c.seq)||c.seq<1||c.s3Key!==releaseKey(c.tenderId,c.slotId,c.releaseId))throw fail('storage_unavailable')
  }
  const checkedHead=(h,c)=>{
    if(!h||h.size!==c.fileSize||h.sha256!==c.fileSha256||!etag(h.etag))throw fail('storage_unavailable')
    return h
  }
  function publicationResponse(c,p,targetVersion,already) {
    return {publicationId:uuid(p.publicationId),releaseId:uuid(c.releaseId),targetVorId:uuid(c.slotId),
      targetVersion:version(targetVersion),s3DocumentId:uuid(p.s3DocumentId),publishedAt:date(p.publishedAt).toISOString(),already}
  }
  const sameContext=(a,b)=>['releaseId','linkId','slotId','tenderId','targetVersion','versionGroupId','slotName','estimateName','currentDocumentId','actorId','s3Key','fileSha256','fileSize']
    .every(k=>a[k]===b[k])
  async function audit(tx,c,signal) {
    writable(signal)
    await tx.query(`insert into public.tender_audit_log(tender_id,event_type,old_value,new_value,description,changed_by_name,changed_by_role)
      values($1,'estimat_vor_published',null,null,'Выпуск живой ВОР EstiMat опубликован участникам',$2,$3)`,
    [c.tenderId,c.actorName??'Пользователь',c.actorRole])
    writable(signal)
  }

  return {
    async publish(who,releaseId,{expectedTargetVersion,signal,deadlineAt}={}) {
      return guarded(async()=>{
        const id=uuid(releaseId),targetVersion=version(expectedTargetVersion)
        writable(signal,deadlineAt)
        const op=signalOf(signal,Math.min(LEASE,Math.max(1,Math.ceil(remaining(deadlineAt)))))
        const reserved=await db.write(who,async tx=>{
          const c=await lock(tx,id,targetVersion,'publish',op)
          if(c.currentPublication?.releaseId===id) {
            // Повтор той же, уже текущей книги — не новая версия файла.
            return {done:publicationResponse(c,c.currentPublication,targetVersion,true)}
          }
          checkedBook(c)
          const docId=randomUUID(),fileName=publicationFileName(c),safeFileName=sanitizeFileName(fileName)
          const key=normalKey(c.tenderId,docId,safeFileName),lease=future(LEASE)
          await tx.mark('internal');writable(op)
          await tx.query(`insert into osp_private.estimat_publication_objects(document_id,tender_id,slot_id,release_id,actor_id,
            safe_file_name,s3_key,lease_until,next_due_at,retain_until) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [docId,c.tenderId,c.slotId,id,c.actorId,safeFileName,key,lease,future(HOUR),future(7*DAY)])
          writable(op)
          return {context:c,docId,fileName,safeFileName,key,lease}
        },writeOpts(op,deadlineAt))
        if(reserved.done)return reserved.done
        const c=reserved.context
        // Не держим DB locks над HEAD/CopyObject/HEAD. У объекта есть
        // долговечный след даже если HTTP/процесс оборвётся после записи.
        const src=checkedHead(await storageCall(s=>storage.head({key:c.s3Key,signal:s}),op,deadlineAt),c)
        if(at()>=date(reserved.lease))throw fail('integration_disabled')
        await storageCall(s=>storage.copy({sourceKey:c.s3Key,key:reserved.key,sourceEtag:src.etag,signal:s}),op,deadlineAt)
        const dest=checkedHead(await storageCall(s=>storage.head({key:reserved.key,signal:s}),op,deadlineAt),c)
        return db.write(who,async tx=>{
          const current=await lock(tx,id,targetVersion,'publish',op)
          if(!sameContext(c,current))throw fail('target_version_conflict',{currentTargetVersion:current.targetVersion})
          await tx.mark('internal');writable(op)
          const lease=(await tx.query(`select document_id from osp_private.estimat_publication_objects
            where document_id=$1 and tender_id=$2 and slot_id=$3 and release_id=$4 and actor_id=$5 and s3_key=$6
              and lease_until>$7 and lease_until>clock_timestamp() for update`,
          [reserved.docId,c.tenderId,c.slotId,id,current.actorId,reserved.key,at()])).rows[0]
          if(!lease)throw fail('target_version_conflict')
          writable(op)
          await tx.query('update osp_private.tender_vor_slots set version_group_id=id where id=$1 and version_group_id is null',[c.slotId])
          writable(op)
          // Новая обычная версия должна стать фактически текущей по тому
          // же created_at/id, что кабинет. Учитываем и старый future timestamp.
          await tx.query(`insert into public.s3_documents(id,owner_type,owner_id,s3_key,file_name,mime_type,size_bytes,
            uploaded_by,uploaded_by_name,doc_category,version_group_id,sha256,content_etag,created_at)
            values($1,'tender',$2,$3,$4,$5,$6,$7,$8,'vor_statement',$9,$10,$11,
              greatest(clock_timestamp(),coalesce((select max(d.created_at)+interval '1 microsecond' from public.s3_documents d
                where d.owner_type='tender' and d.owner_id=$2 and d.version_group_id=$9 and d.doc_category in ('vor','vor_statement')),clock_timestamp())))`,
          [reserved.docId,c.tenderId,reserved.key,reserved.fileName,MIME,c.fileSize,current.actorId,current.actorName,c.slotId,c.fileSha256,dest.etag])
          writable(op)
          const when=(await tx.query('select clock_timestamp() as t')).rows[0].t
          writable(op)
          // Первое старое поле публикации остаётся неизменяемым. Новое
          // событие при возврате токена не создаёт новый ready выпуск.
          await tx.query(`update osp_private.estimat_vor_releases set published_at=$2,published_by=$3,s3_document_id=$4
            where id=$1 and published_at is null`,[id,when,current.actorId,reserved.docId])
          writable(op)
          const event=(await tx.query(`insert into osp_private.estimat_vor_publications(tender_id,slot_id,release_id,s3_document_id,published_by,published_at)
            values($1,$2,$3,$4,$5,$6) returning id as "publicationId",s3_document_id as "s3DocumentId",published_at as "publishedAt"`,
          [c.tenderId,c.slotId,id,reserved.docId,current.actorId,when])).rows[0]
          writable(op)
          const changed=(await tx.query('update osp_private.tender_vor_slots set row_version=row_version+1 where id=$1 and row_version::text=$2 returning row_version::text as version',
            [c.slotId,targetVersion])).rows[0]
          if(!changed)throw fail('target_version_conflict')
          await audit(tx,current,op)
          const removed=await tx.query('delete from osp_private.estimat_publication_objects where document_id=$1',[reserved.docId])
          if(removed.rowCount!==1)throw fail('target_version_conflict')
          writable(op)
          return publicationResponse(current,event,changed.version,false)
        },writeOpts(op,deadlineAt,true))
      })
    },
    async loadEstimate(who,releaseId,opts={}) {
      return guarded(async()=>{
        const id=uuid(releaseId),targetVersion=version(opts.expectedTargetVersion)
        if(!Object.hasOwn(opts,'expectedEstimateVersion'))throw fail('invalid_request')
        const expected=opts.expectedEstimateVersion===null?null:uuid(opts.expectedEstimateVersion)
        const name=opts.estimateName??null
        if(name!==null&&(typeof name!=='string'||!name||name.trim()!==name||name.length>500||name.includes('\u0000')))throw fail('invalid_request')
        writable(opts.signal,opts.deadlineAt)
        const op=signalOf(opts.signal)
        return db.write(who,async tx=>{
          writable(op)
          const result=(await tx.query('select osp_private.estimat_load_release($1,$2,$3,$4) as r',[id,targetVersion,name,expected])).rows[0]?.r
          writable(op)
          if(!result||result.releaseId!==id||typeof result.already!=='boolean'||typeof result.estimateName!=='string'
            ||!result.version||!Number.isInteger(result.version.rows)||result.version.rows<0)throw fail('publication_unavailable')
          // Узкий результат; SQL возвращает только мету версии, никакого состава.
          const v=result.version
          return {releaseId:id,targetVorId:uuid(result.targetVorId),targetVersion:version(result.targetVersion),estimateName:result.estimateName,
            version:{version_id:uuid(v.version_id),seq:v.seq,rows:v.rows,previous_version_id:v.previous_version_id?uuid(v.previous_version_id):null,
              previous_seq:v.previous_seq,previous_kept:v.previous_kept,kp_counterparties:v.kp_counterparties},already:result.already}
        },writeOpts(op,opts.deadlineAt,true))
      })
    },
    async cleanupPublicationObjects({limit=20,signal,deadlineAt}={}) {
      return guarded(async()=>{
        if(!Number.isInteger(limit)||limit<1)throw fail('invalid_request')
        if(blocked(signal))return {examined:0,deleted:0}
        limit=Math.min(limit,20)
        const due=await db.read(null,async tx=>(await tx.query(`select document_id as id,tender_id as "tenderId" from osp_private.estimat_publication_objects
          where next_due_at<=$1 and lease_until<=$1 order by next_due_at,document_id limit $2`,[at(),limit])).rows,readOpts(signal,deadlineAt))
        let examined=0,deleted=0
        for(const candidate of due) {
          if(blocked(signal)||remaining(deadlineAt)<=0)break
          const item=await db.write(null,async tx=>{
            writable(signal)
            // Такой же порядок общего замка и ledger, как у publish.
            await tx.query("select pg_advisory_xact_lock(hashtextextended('tender_estimate_scope:'||$1::uuid::text,0))",[candidate.tenderId])
            const row=(await tx.query(`select document_id as id,tender_id as "tenderId",safe_file_name as "safeName",s3_key as key,retain_until as "retainUntil"
              from osp_private.estimat_publication_objects where document_id=$1 and tender_id=$2 and next_due_at<=$3 and lease_until<=$3 for update`,
            [candidate.id,candidate.tenderId,at()])).rows[0]
            if(!row)return null
            writable(signal)
            const confirmed=(await tx.query(`select exists(select 1 from public.s3_documents where id=$1 or s3_key=$2)
              or exists(select 1 from osp_private.estimat_vor_publications where s3_document_id=$1) as ok`,[row.id,row.key])).rows[0].ok
            if(confirmed) {
              await tx.query('delete from osp_private.estimat_publication_objects where document_id=$1',[row.id]);writable(signal);return null
            }
            if(row.key!==normalKey(row.tenderId,row.id,row.safeName))throw fail('publication_unavailable')
            const nextDue=future(5*60_000)
            writable(signal)
            await tx.query('update osp_private.estimat_publication_objects set lease_until=least(lease_until,clock_timestamp()),next_due_at=$2 where document_id=$1',
              [row.id,nextDue])
            writable(signal)
            return {...row,nextDue}
          },writeOpts(signal,deadlineAt))
          if(!item||blocked(signal))continue
          examined++
          try{
            await storageCall(s=>storage.delete({key:item.key,signal:s}),signal,deadlineAt)
            deleted++
            if(!blocked(signal))await db.write(null,async tx=>{
              writable(signal)
              // Неоднозначная поздняя копия — проверяем снова в течение 7 суток.
              if(date(item.retainUntil)<=at())await tx.query('delete from osp_private.estimat_publication_objects where document_id=$1 and next_due_at=$2',[item.id,item.nextDue])
              else await tx.query('update osp_private.estimat_publication_objects set next_due_at=$3 where document_id=$1 and next_due_at=$2',[item.id,item.nextDue,future(DAY)])
              writable(signal)
            },writeOpts(signal,deadlineAt))
          }catch{/* повтор удаления на следующем такте; ключ/SQL наружу не выдаём */}
        }
        return {examined,deleted}
      })
    },
  }
}
