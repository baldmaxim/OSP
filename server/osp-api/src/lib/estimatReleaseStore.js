// Э7: частное ядро. Внешнее чтение и S3 никогда не выполняются под блокировкой тендера.
// Снимок книги не содержит цен; базис хранит только внутренний priceToken для сигнала.
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { isEstimatContentToken, validateVorContent } from './estimatVorContract.js'
import { decodeEstimatContent } from './estimatLiveStore.js'
import { buildEstimatBasis, estimatActuality } from '../shared/estimatLiveDiff.js'
import { createEstimatReleaseSnapshot } from '../shared/estimatVorBook.js'
import { ESTIMAT_BOOK_PUBLICATION_ERRORS, ESTIMAT_BOOK_SKIP_REASONS, estimatBookExpectation } from '../shared/estimatBookCheck.js'
import { sleepAbortable } from './estimatClient.js'
import { ESTIMAT_BOOK_CHECK_RSS_MB, ESTIMAT_BOOK_CHECK_TIMEOUT_MS, runCheckChild } from './estimatBookCheckRun.js'
import { WorkbookResourceError, withWorkbookResource } from './workbookResource.js'
import { ESTIMAT_NO_SCHEMA_CODES } from './estimatCapability.js'
import { DB_COMMIT_UNCERTAIN, dbDeadlineError } from './db.js'

const MiB=1024*1024
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HASH=/^[0-9a-f]{64}$/
const PUBLICATION_ERRORS=new Set([null,...ESTIMAT_BOOK_PUBLICATION_ERRORS])
const LEASE_MS=10*60_000, HOUR=3600_000, DAY=24*HOUR
const PUT_MS=90_000, DOWNLOAD_SEC=300
// Версия обработки ОСП у новых выпусков: файл — книга EstiMat как есть (не поколение генератора EstiMat, оно — в журнале службы).
// Входит в ключ готового выпуска (slot, link, content_token, generator_version): прежние выпуски «estimat-vor-1» не переиспользуются.
export const ESTIMAT_BOOK_RELEASE_VERSION='estimat-book-1'
// Сроки пути выпуска (операция маршрута — 170 с, плана §3 «Сроки»). Сумма пределов шагов больше 170 с, поэтому срок книги и проверки
// считается от остатка с резервами на то, что идёт после шага; остатка меньше резерва — отказ ДО тяжёлой работы, а не после неё.
//   RESERVE_AFTER_PUT   = темп (≤ 1,4 с при 45 запр./мин) + /content №2 (12 с, с очередью FIFO) + COMMIT (5 с) ≈ 20 с;
//   RESERVE_AFTER_CHECK = PUT + HEAD книги ≤ 30 МиБ (до 30 с) + RESERVE_AFTER_PUT ≈ 50 с;
//   RESERVE_AFTER_BOOK  = RESERVE_AFTER_CHECK + минимальный срок проверки MIN_CHECK_MS (20 с) = 70 с.
// MIN_BOOK_MS — наименьший срок самого скачивания книги, при котором запрос ещё имеет смысл (иначе отказ до запроса): книга
// запрашивается, только если остаток ≥ RESERVE_AFTER_BOOK + MIN_BOOK_MS = 75 с.
// CHECK_MS_PER_MIB — ожидаемое время дочерней проверки на МиБ книги. Замер 2026-12-21 (без квоты CPU): CPU проверки 1,2–1,66 с/МиБ
// (p95), книга large 5,76 МиБ — 6,5–7,1 с CPU. Контейнер osp-api на проде ограничен `cpus: 0.45` (deploy/docker/compose.yml), дочерний
// процесс — в той же cgroup: 1,66 / 0,45 ≈ 3,7 с/МиБ, с запасом ×~1,35 — 5 с/МиБ (large ≈ 15–20 с на проде). Проверка начинается,
// только если остаток − RESERVE_AFTER_CHECK ≥ max(MIN_CHECK_MS, CHECK_MS_PER_MIB × МиБ книги).
// HEAVY_TIMEOUT_MS — итог `timeout` дочерней проверки доказывает «книга слишком тяжела» (book_too_heavy), только если процессу дали
// срок ≥ max(HEAVY_TIMEOUT_MS, 2 × ожидаемого по размеру); на урезанном остатком сроке `timeout` — временный verification_failed.
// CHECK_QUEUE_MS — предел ожидания очереди содержимого перед проверкой (не срок самой проверки); истёк — release_busy.
const RESERVE_AFTER_PUT=20_000, RESERVE_AFTER_CHECK=50_000, MIN_CHECK_MS=20_000
const RESERVE_AFTER_BOOK=RESERVE_AFTER_CHECK+MIN_CHECK_MS, MIN_BOOK_MS=5_000
const CHECK_MS_PER_MIB=5_000, HEAVY_TIMEOUT_MS=60_000, CHECK_QUEUE_MS=15_000
const expectedCheckMs=size=>Math.max(MIN_CHECK_MS,Math.ceil(CHECK_MS_PER_MIB*size/MiB))
// HEAVY_BOOK_MIB — книга больше этого размера заведомо не пройдёт проверку с кучей ESTIMAT_BOOK_CHECK_HEAP_MB: замер 2026-12-21, куча
// 192 МБ — книга 2× large (11,4 МиБ) падает `memory` 4 из 4, процессу нужно 18–20 МБ кучи на МиБ даже у самого компактного профиля;
// 10–12 МиБ решает сама проверка (`memory`). Постоянный book_too_heavy сразу, без очереди и без запуска процесса, а не «повторите
// позже». Предел тела ESTIMAT_BOOK_MAX_BYTES (по умолчанию 30 МиБ) не меняется: книги 12–30 МиБ скачиваются только ради этого отказа.
// Память процесса по размеру книги: RSS ≈ 170 + 32 × МиБ (замер), + 80 МиБ запаса, но не больше ESTIMAT_BOOK_CHECK_RSS_MB.
const HEAVY_BOOK_MIB=12
const checkMemoryMiB=size=>Math.min(ESTIMAT_BOOK_CHECK_RSS_MB,Math.ceil(170+32*size/MiB+80))
const BOOK_RETRY_MAX_SEC=120
const MAX_SHEET_ROW=1_048_576
const SKIP_REASONS=new Set(ESTIMAT_BOOK_SKIP_REASONS)
const MIME='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const ERRORS={
  invalid_request:[400,'Неверные данные запроса'],
  forbidden:[403,'Недостаточно прав'],
  actor_forbidden:[403,'Недостаточно прав'],
  tender_not_found:[404,'Тендер или связь не найдены'],
  release_not_found:[404,'Готовый выпуск не найден'],
  tender_not_active:[409,'Тендер не допускает изменение ВОР'],
  project_mismatch:[409,'Источник не соответствует действующей привязке'],
  object_not_enabled:[409,'Живые ВОР на объекте выключены'],
  target_version_conflict:[409,'Слот изменился — перечитайте ВОР'],
  source_changed:[409,'Состав изменился — просмотрите ВОР снова'],
  source_archived:[409,'Источник архивный или помечен на удаление'],
  source_not_found:[409,'Источник не найден'],
  source_selection_unknown:[409,'Неизвестен сохранённый отбор ВОР'],
  source_stale:[409,'Сначала проверьте актуальность источника'],
  idempotency_conflict:[409,'Ключ повтора использован с другими параметрами'],
  idempotency_in_progress:[409,'Формирование выпуска уже выполняется'],
  source_too_large:[413,'Состав превышает безопасный предел формирования книги'],
  estimat_unavailable:[503,'Не удалось проверить содержимое EstiMat'],
  integration_disabled:[503,'Изменения живых ВОР временно выключены'],
  storage_unavailable:[503,'Не удалось сохранить или скачать книгу выпуска'],
  verification_failed:[503,'Не удалось проверить книгу EstiMat — повторите позже'],
  unsupported_content:[422,'Состав нельзя сохранить без искажения'],
  release_busy:[503,'Формируется другой выпуск — повторите позже'],
  book_not_in_api:[503,'EstiMat пока не отдаёт книгу ВОР — выпуск недоступен'],
  book_too_heavy:[422,'Книга EstiMat слишком тяжела для кабинета подрядчика — разделите ВОР в EstiMat'],
  // Только явные проверки остатка срока ядра; отмена клиента, остановка службы и барьер — integration_disabled.
  release_deadline:[503,'Не хватило времени сформировать выпуск — повторите позже'],
}
// Белый список details по коду: наружу (в ответ маршрута) уходят только эти поля и только допустимых значений.
function safeDetails(code,details) {
  if (!details||typeof details!=='object') return undefined
  if (code==='source_changed') return isEstimatContentToken(details.currentContentToken)?{currentContentToken:details.currentContentToken}:undefined
  if (code==='unsupported_content') {
    return Number.isInteger(details.kpRow)&&details.kpRow>=1&&details.kpRow<=MAX_SHEET_ROW&&SKIP_REASONS.has(details.reason)
      ?{kpRow:details.kpRow,reason:details.reason}:undefined
  }
  if (code==='estimat_unavailable') {
    return Number.isInteger(details.retryAfter)&&details.retryAfter>=1&&details.retryAfter<=BOOK_RETRY_MAX_SEC?{retryAfter:details.retryAfter}:undefined
  }
  return undefined
}
export class EstimatReleaseError extends Error {
  constructor(code,details) {
    if (!Object.hasOwn(ERRORS,code)) code='estimat_unavailable'
    super(ERRORS[code][1])
    this.name='EstimatReleaseError'
    this.code=code;this.error=code;this.status=ERRORS[code][0]
    const safe=safeDetails(code,details)
    if (safe!==undefined) this.details=safe
    // Retry-After маршрута: у «занято» и «не хватило времени» — 5 с; у «EstiMat недоступен» — срок, названный EstiMat, иначе 5 с.
    if (code==='idempotency_in_progress'||code==='release_busy'||code==='release_deadline') this.retryAfter=5
    else if (code==='estimat_unavailable') this.retryAfter=safe?.retryAfter??5
  }
}
const fail=(code,details)=>new EstimatReleaseError(code,details)
const uuid=value=>{
  if (typeof value!=='string'||!UUID.test(value)||value.length!==36) throw fail('invalid_request')
  return value.toLowerCase()
}
const token=value=>{
  if (!isEstimatContentToken(value)) throw fail('invalid_request')
  return value
}
const date=value=>{
  if (value==null||!Number.isFinite(new Date(value).getTime())) throw fail('invalid_request')
  return new Date(value)
}
const sha=value=>createHash('sha256').update(value).digest('hex')
const keyOf=(t,s,r)=>'estimat-releases/'+uuid(t)+'/'+uuid(s)+'/'+uuid(r)+'.xlsx'
const changed=value=>fail('source_changed',isEstimatContentToken(value)?{currentContentToken:value}:undefined)
const isZip=b=>b instanceof Uint8Array&&b.length>=4&&b[0]===0x50&&b[1]===0x4b&&b[2]===3&&b[3]===4
// Срок, названный EstiMat (Retry-After / тело отказа), — в секундах 1…120 для ответа клиенту.
const retryDetails=err=>{
  const ms=err?.retryAfterMs
  return Number.isFinite(ms)&&ms>=0?{retryAfter:Math.min(BOOK_RETRY_MAX_SEC,Math.max(1,Math.ceil(ms/1000)))}:undefined
}
function safeError(err) {
  if (err instanceof EstimatReleaseError) return err
  if (err?.code===DB_COMMIT_UNCERTAIN) return Object.assign(fail('estimat_unavailable'),{commitUncertain:true})
  if (dbDeadlineError(err)) return fail('integration_disabled')
  if (ESTIMAT_NO_SCHEMA_CODES.includes(err?.code)||ESTIMAT_NO_SCHEMA_CODES.includes(err?.cause?.code)) {
    return Object.assign(fail('integration_disabled'),{noSchema:true})
  }
  if (err instanceof WorkbookResourceError) return fail(err.code==='busy'?'release_busy':'integration_disabled')
  if (['EM403','EM404','EM409','EM422'].includes(err?.code)&&Object.hasOwn(ERRORS,err.message)) return fail(err.message)
  // Нет операции книги в спецификации EstiMat: свой код, а не «EstiMat недоступен».
  if (err?.tenderError==='book_not_in_api'||err?.code==='book_not_in_api') return fail('book_not_in_api')
  if (err?.tenderError==='source_changed'||err?.code==='source_changed') return changed(err.contentToken)
  if (['source_not_found','source_selection_unknown','source_archived','project_mismatch','integration_disabled','source_too_large'].includes(err?.tenderError)) {
    return fail(err.tenderError)
  }
  if (err?.code==='too_large') return fail('source_too_large')
  if (err?.code==='unsupported_content') return fail('unsupported_content')
  if (err?.code==='invalid_snapshot'||err?.code==='verification_failed') return fail('verification_failed')
  if (err?.code==='aborted') return fail('integration_disabled')
  return fail('estimat_unavailable',retryDetails(err))
}

// Расширенный серверный предел только при конечной известной границе процесса.
// Даже штатный небольшой выпуск при недостатке памяти не запускаем. Резерв
// оставляем прочим запросам; не обещаем фиксированную вместимость по числу строк.
// RSS процесса не учитывает дочерний XLSX parser. Берём usage ограничивающей
// cgroup (v2/v1), включая дочерние процессы. Unlimited/нечитаемый счётчик
// никогда не даёт право повышать штатный предел.
export function releaseMemoryInfo() {
  const rss=process.memoryUsage().rss
  const processLimit=process.constrainedMemory?.()
  let memoryLimit=Number.isSafeInteger(processLimit)&&processLimit>0?processLimit:null
  let aggregateBytes=null, foundLimit=null, headroom=Infinity
  const integer=file=>{
    try {
      const n=Number(readFileSync(file,'utf8').trim())
      return Number.isSafeInteger(n)&&n>=0?n:null
    }catch{return null}
  }
  try {
    for(const line of readFileSync('/proc/self/cgroup','utf8').trim().split('\n')) {
      const [hierarchy,controllers,relative]=line.split(':')
      const v2=hierarchy==='0'&&controllers===''
      if(!v2&&!controllers?.split(',').includes('memory'))continue
      if(!relative?.startsWith('/')||relative.split('/').includes('..'))continue
      const root=v2?'/sys/fs/cgroup':'/sys/fs/cgroup/memory'
      let dir=path.join(root,relative)
      for(;;) {
        const limit=integer(path.join(dir,v2?'memory.max':'memory.limit_in_bytes'))
        const usage=integer(path.join(dir,v2?'memory.current':'memory.usage_in_bytes'))
        if(limit&&usage!==null&&(limit-usage<headroom)) {
          foundLimit=limit;aggregateBytes=usage;headroom=limit-usage
        }
        if(dir===root)break
        const parent=path.dirname(dir)
        if(parent===dir||!parent.startsWith(root))break
        dir=parent
      }
    }
  }catch{/* без достоверной границы действует только штатный предел */}
  if(foundLimit!==null)memoryLimit=memoryLimit===null?foundLimit:Math.min(memoryLimit,foundLimit)
  return {memoryLimit,rss,aggregateBytes}
}
export function releaseBookOptions(load,{memoryLimit,rss,aggregateBytes}={}) {
  const defaults={maxCells:80_000,maxTextBytes:2*MiB,maxRows:12_500}
  const known=Number.isSafeInteger(memoryLimit)&&memoryLimit>0&&Number.isFinite(rss)&&rss>0
  const aggregateKnown=known&&Number.isSafeInteger(aggregateBytes)&&aggregateBytes>=0
  const used=aggregateKnown?Math.max(rss,aggregateBytes):rss
  if (!load||!Number.isFinite(load.estimatedExtraBytes)||load.estimatedExtraBytes<0
      ||![load.cells,load.textBytes,load.rows].every(n=>Number.isSafeInteger(n)&&n>=0)) throw fail('verification_failed')
  if (known&&load.estimatedExtraBytes>memoryLimit-used-Math.max(128*MiB,memoryLimit/8)) throw fail('source_too_large')
  if (load.cells<=defaults.maxCells&&load.textBytes<=defaults.maxTextBytes&&load.rows<=defaults.maxRows) return {limits:defaults}
  if (!aggregateKnown) throw fail('source_too_large')
  // Точный рассчитанный предел (а не произвольное отключение hard limits).
  return {limits:{maxCells:Math.max(defaults.maxCells,load.cells),
    maxTextBytes:Math.max(defaults.maxTextBytes,load.textBytes),maxRows:Math.max(defaults.maxRows,load.rows)}}
}

// AWS используется только с явно предоставленным клиентом/закрытым bucket.
// URL подписывается для одного ключа, имя не зависит от пользовательского ввода.
export function createEstimatReleaseStorage({s3,bucket}) {
  if (!s3||!bucket) throw fail('storage_unavailable')
  const opts=signal=>({abortSignal:signal})
  const validKey=key=>{
    const m=/^estimat-releases\/([^/]+)\/([^/]+)\/([^/]+)\.xlsx$/.exec(key)
    if (!m||keyOf(m[1],m[2],m[3])!==key) throw fail('storage_unavailable')
    return key
  }
  return {
    async put({key,bytes,sha256,signal}) {
      await s3.send(new PutObjectCommand({Bucket:bucket,Key:validKey(key),Body:bytes,ContentType:MIME,
        ContentLength:bytes.byteLength,ContentMD5:createHash('md5').update(bytes).digest('base64'),Metadata:{sha256},IfNoneMatch:'*'}),opts(signal))
    },
    async head({key,signal}) {
      const head=await s3.send(new HeadObjectCommand({Bucket:bucket,Key:validKey(key)}),opts(signal))
      return {size:head.ContentLength,sha256:head.Metadata?.sha256}
    },
    async delete({key,signal}) {
      await s3.send(new DeleteObjectCommand({Bucket:bucket,Key:validKey(key)}),opts(signal))
    },
    async sign({key,fileName,expiresIn,signal}) {
      if (signal?.aborted) throw fail('integration_disabled')
      return getSignedUrl(s3,new GetObjectCommand({Bucket:bucket,Key:validKey(key),
        ResponseContentDisposition:'attachment; filename="VOR.xlsx"; filename*=UTF-8\'\''+encodeURIComponent(fileName)}),{expiresIn})
    },
  }
}

const CURRENT=`select l.id as "linkId",l.slot_id as "slotId",l.tender_id as "tenderId",l.object_id as "objectId",
  l.project_id as "projectId",l.estimate_id as "estimateId",l.source_vor_id as "sourceVorId",l.source_vor_no as "sourceVorNo",
  l.ack_basis_id as "ackBasisId",l.last_release_id as "lastReleaseId",s.row_version::text as "targetVersion"
  from osp_private.estimat_vor_links l join osp_private.tender_vor_slots s on s.id=l.slot_id
  where l.id=$1 and l.state='active' and s.archived_at is null for update of s`
const CACHE=`select status,force_full as "forceFull",ok_at as "okAt",payload is not null as "hasPayload",
  content_token as "contentToken",price_token as "priceToken",hash_schema_version as "hashSchemaVersion",
  current_revision_id as "currentRevisionId",name,archived,deletion_marked as "deletionMarked",
  case when octet_length(payload)<=$4::integer then payload else null end as payload,
  octet_length(payload) as "payloadLength",payload_sha256 as "payloadSha256"
  from osp_private.estimat_live_sources where source_vor_id=$1 and project_id=$2 and estimate_id=$3 for update`
const READY=`select r.id as "releaseId",r.seq,r.content_token as "contentToken",r.generator_version as "generatorVersion",
  r.file_size as "fileSize",r.created_at as "createdAt",r.published_at as "publishedAt",r.published_by as "publishedBy",
  r.s3_document_id as "s3DocumentId",r.basis_id as "basisId",r.s3_key as "s3Key",
  r.file_sha256 as "fileSha256",r.snapshot_sha256 as "snapshotSha256",r.publication_checked as "publicationChecked",
  r.publication_error as "publicationError",case when r.publication_checked then r.publication_error is not distinct from 'empty'
    else jsonb_array_length(b.rows)=0 end as empty
  from osp_private.estimat_vor_releases r join osp_private.estimat_vor_bases b
  on b.id=r.basis_id and b.link_id=r.link_id and b.content_token=r.content_token and b.kind='release'
  where r.link_id=$1 and r.slot_id=$2 and r.content_token=$3 and r.generator_version=$4 and r.status='ready'`
const REQUEST=`actor_id=$1 and idempotency_key=$2 and claim_id=$3 and lease_until is not null`
const ids=c=>[c.sourceVorId,c.projectId,c.estimateId]
const claimArgs=c=>[c.actorId,c.key,c.claimId]
const same=(a,b)=>a.linkId===b.linkId&&a.slotId===b.slotId&&a.tenderId===b.tenderId&&a.objectId===b.objectId
  &&a.sourceVorId===b.sourceVorId&&a.projectId===b.projectId&&a.estimateId===b.estimateId&&a.targetVersion===b.targetVersion
function sourceCheck(data,c,expected) {
  try { validateVorContent({data}) } catch { throw fail('estimat_unavailable') }
  if (data.vorId.toLowerCase()!==c.sourceVorId||data.projectId.toLowerCase()!==c.projectId
      ||data.estimateId.toLowerCase()!==c.estimateId||data.vorNo!==c.sourceVorNo) throw fail('project_mismatch')
  if (data.archived||data.deletionMarked) throw fail('source_archived')
  if (data.contentToken!==expected) throw changed(data.contentToken)
}
function response(row,c,version,status) {
  const fileSize=Number(row.fileSize)
  if (!Number.isSafeInteger(fileSize)||fileSize<=0||fileSize>30*MiB||!Number.isInteger(row.seq)||row.seq<1
      ||typeof row.empty!=='boolean'||row.publicationChecked!==true||!PUBLICATION_ERRORS.has(row.publicationError)
      ||row.empty!==(row.publicationError==='empty')||!HASH.test(row.fileSha256)||!HASH.test(row.snapshotSha256)
      ||row.s3Key!==keyOf(c.tenderId,c.slotId,row.releaseId)) throw fail('verification_failed')
  return {httpStatus:status,body:{releaseId:uuid(row.releaseId),seq:row.seq,contentToken:token(row.contentToken),
    generatorVersion:row.generatorVersion,fileSize,createdAt:date(row.createdAt).toISOString(),
    publishedAt:row.publishedAt?date(row.publishedAt).toISOString():null,publishedBy:row.publishedBy??null,
    s3DocumentId:row.s3DocumentId??null,linkId:c.linkId,targetVorId:c.slotId,targetVersion:version,empty:row.empty,publicationError:row.publicationError}}
}
function replayOf(result) {
  if (!result) return null
  const b=result.body
  if (![200,201].includes(result.httpStatus)||!b||Object.keys(b).sort().join(',')!==
    'contentToken,createdAt,empty,fileSize,generatorVersion,linkId,publicationError,publishedAt,publishedBy,releaseId,s3DocumentId,seq,targetVersion,targetVorId'
      ||typeof b.empty!=='boolean'||!PUBLICATION_ERRORS.has(b.publicationError)||b.empty!==(b.publicationError==='empty')||typeof b.generatorVersion!=='string'||!Number.isSafeInteger(b.fileSize)
      ||!Number.isInteger(b.seq)||typeof b.targetVersion!=='string') throw fail('verification_failed')
  uuid(b.releaseId);uuid(b.linkId);uuid(b.targetVorId);token(b.contentToken);date(b.createdAt)
  if (b.publishedAt!==null) date(b.publishedAt)
  if (b.publishedBy!==null) uuid(b.publishedBy)
  if (b.s3DocumentId!==null) uuid(b.s3DocumentId)
  return result
}

// createSnapshot — снимок для базиса из ответа /content (подставной — в тестах); checkBook — проверка книги дочерним процессом
// (runCheckChild; подставная — в тестах); log — журнал службы (pino-подобный: info/warn), пишет только коды, виды, номера строк и
// признаки — никогда значения ячеек, наименования и ключи.
export function createEstimatReleaseStore({db,liveStore,runtime,storage,createSnapshot=createEstimatReleaseSnapshot,checkBook=runCheckChild,log,
  now=Date.now,isReadOnly=()=>true,intervalSec=300,maxBytes=32*MiB,memoryInfo=releaseMemoryInfo,sleep=sleepAbortable}) {
  if (!db||!liveStore||!runtime||!storage||typeof createSnapshot!=='function'||typeof checkBook!=='function'||typeof now!=='function'
      ||typeof isReadOnly!=='function'
      ||!Number.isInteger(intervalSec)||intervalSec<60||intervalSec>1800||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>64*MiB) throw fail('invalid_request')
  const gen=ESTIMAT_BOOK_RELEASE_VERSION
  const journal=(level,fields,text)=>{try{log?.[level]?.(fields,text)}catch{/* журнал не меняет исход выпуска */}}
  const bookMaxBytes=()=>Number.isSafeInteger(runtime.config?.bookMaxBytes)&&runtime.config.bookMaxBytes>0?runtime.config.bookMaxBytes:30*MiB
  const bookTimeoutMs=()=>Number.isSafeInteger(runtime.config?.bookTimeoutMs)&&runtime.config.bookTimeoutMs>0?runtime.config.bookTimeoutMs:45_000
  const maxPayload=maxBytes+65536
  const reserveCheck=(cost=0)=>releaseBookOptions({cells:0,textBytes:0,rows:0,estimatedExtraBytes:cost},memoryInfo())
  // До чтения не знаем размер JSON: 32 MiB wire по измерениям требует
  // ~176 MiB RSS. 6× верхний предел включает разбор/валидацию/кодек;
  // retained snapshot и остальные аллокации уже входят в aggregate/RSS.
  const reserveRaw=()=>reserveCheck(6*maxBytes)
  // Новые резервы (книга, проверка): нехватка памяти ОСП — «занято, повторите позже», а не «состав слишком велик».
  const reserveNew=cost=>{
    try{reserveCheck(cost)}catch(err){throw err?.code==='source_too_large'?fail('release_busy'):err}
  }
  const at=()=>date(now())
  const future=(ms)=>new Date(at().getTime()+ms)
  const blocked=signal=>{try{return Boolean(signal?.aborted||runtime.abortSignal?.aborted||isReadOnly())}catch{return true}}
  const writable=signal=>{if(blocked(signal)) throw fail('integration_disabled')}
  const remainingBudget=deadlineAt=>deadlineAt===undefined?Infinity:deadlineAt-performance.now()
  const alive=(signal,deadlineAt)=>{if(signal?.aborted||runtime.abortSignal?.aborted||remainingBudget(deadlineAt)<=0)throw fail('integration_disabled')}
  const activeWrite=(signal,deadlineAt,assertCreate)=>{
    alive(signal,deadlineAt)
    writable(signal)
    if(runtime.capability?.active&&!runtime.capability.active())throw fail('integration_disabled')
    assertCreate?.()
  }
  const guarded=async fn=>{try{return await fn()}catch(err){throw safeError(err)}}
  // Ровно тот же монотонный предел на выдачу соединения, SQL и COMMIT.
  // После подтверждённого COMMIT обёртка БД возвращает успешный результат.
  const readOpts=(signal,deadlineAt)=>({signal,deadlineAt})
  const writeOpts=(signal,deadlineAt,{assertCreate,active=false,holdUntil,reportCommitUncertain=false}={})=>({
    signal,deadlineAt,reportCommitUncertain,onOutstanding:holdUntil,
    canStart:()=>{
      if(active)activeWrite(signal,deadlineAt,assertCreate)
      else {alive(signal,deadlineAt);writable(signal)}
      return true
    },
  })
  const holdBoth=(a,b)=>promise=>{a?.(promise);b?.(promise)}
  let forming=false // даже между двумя свежими чтениями один большой снимок выпуска в процессе
  const operationSignal=(signal,timeout)=>AbortSignal.any([
    ...(signal?[signal]:[]),...(runtime.abortSignal?[runtime.abortSignal]:[]),
    ...(timeout!==undefined?[AbortSignal.timeout(Math.max(1,timeout))]:[]),
  ])
  const checkLease=(claim,signal,deadlineAt,assertCreate)=>{
    activeWrite(signal,deadlineAt,assertCreate)
    if(at()>=date(claim.lease))throw fail('idempotency_in_progress')
  }
  async function paceSecond(claim,firstCheckedAt,signal,deadlineAt,assertCreate) {
    checkLease(claim,signal,deadlineAt,assertCreate)
    const rate=runtime.config?.ratePerMinute
    if(Number.isInteger(rate)&&rate>=1&&rate<=60) {
      const interval=Math.ceil(60_000/rate)
      const elapsed=Math.max(0,at()-date(firstCheckedAt))
      const wait=Math.max(0,interval-elapsed)
      if(wait) {
        if(at().getTime()+wait>=date(claim.lease).getTime())throw fail('idempotency_in_progress')
        if(wait>=remainingBudget(deadlineAt))throw fail('integration_disabled')
        // Не занимаем FIFO content на добровольном ожидании: следующий
        // expected GET по-прежнему имеет общие 12 с, в том числе очередь
        // и настоящий rate limiter. Чужая активность может дать busy.
        await sleep(wait,signal)
      }
    }
    checkLease(claim,signal,deadlineAt,assertCreate)
  }
  const cleanupSignal=()=>operationSignal(undefined,5_000)


  async function context(tx,link,signal) {
    writable(signal)
    await tx.query('select osp_private.estimat_link_require($1,\'edit\')',[link])
    await tx.mark('internal')
    const c=(await tx.query(CURRENT,[link])).rows[0]
    if (!c) throw fail('target_version_conflict')
    const actor=(await tx.query(`select auth.uid() as id,role,nullif(btrim(full_name),'') as name from public.user_roles
      where user_id=auth.uid() and is_approved and not is_blocked and counterparty_id is null and role<>'contractor'`)).rows[0]
    if (!actor) throw fail('actor_forbidden')
    writable(signal)
    return {...c,actor}
  }
  async function snapshotFromCache(tx,c,expected,signal) {
    const row=(await tx.query(CACHE,[...ids(c),maxPayload])).rows[0]
    writable(signal)
    if (row?.status==='not_found') throw fail('source_not_found')
    if (row?.status==='selection_unknown') throw fail('source_selection_unknown')
    if (!row||row.forceFull||!estimatActuality(row,null,{now:at(),intervalSec}).fresh) throw fail('source_stale')
    if (row.payloadLength>maxPayload) throw fail('source_too_large')
    let data
    try{data=await decodeEstimatContent(row.payload,row.payloadSha256,maxBytes)}catch(err){
      writable(signal);throw err?.code==='too_large'?fail('source_too_large'):fail('estimat_unavailable')
    }
    writable(signal)
    if (data.contentToken!==row.contentToken||data.priceToken!==row.priceToken||data.hashSchemaVersion!==row.hashSchemaVersion
      ||data.name!==row.name||data.archived!==row.archived||data.deletionMarked!==row.deletionMarked
      ||(data.currentRevision?.id.toLowerCase()??null)!==(row.currentRevisionId?.toLowerCase()??null)) throw fail('estimat_unavailable')
    sourceCheck(data,c,expected)
    return {data,okAt:row.okAt}
  }
  async function saveProof(tx,c,expected,result,request,signal) {
    writable(signal);sourceCheck(result.data,c,expected)
    if (!await liveStore.writeContent(tx,result.data,{etag:result.etag,checkedAt:date(request.checkedAt),intervalSec,signal})) {
      // Новый опрос победил. Не перетираем его; принимаем только свежий
      // проверенный снимок той же тройки и того же ожидаемого токена.
      writable(signal)
      result.data=null
      await snapshotFromCache(tx,c,expected,signal)
    }
    writable(signal)
  }
  async function insertBasis(tx,c,b,kind,signal) {
    writable(signal)
    const r=(await tx.query(`insert into osp_private.estimat_vor_bases(link_id,kind,content_token,price_token,hash_schema_version,
      source_name,source_archived,source_deletion_marked,filters,rows,reviewed_by)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11) returning id,created_at as "createdAt"`,
    [c.linkId,kind,b.contentToken,b.priceToken,b.hashSchemaVersion,b.sourceName,b.sourceArchived,b.sourceDeletionMarked,
      JSON.stringify(b.filters),JSON.stringify(b.rows),c.actor.id])).rows[0]
    writable(signal);return r
  }
  async function audit(tx,c,kind,signal) {
    writable(signal)
    await tx.query(`insert into public.tender_audit_log(tender_id,event_type,old_value,new_value,description,changed_by_name,changed_by_role)
      values($1,$2,null,null,$3,$4,$5)`,[c.tenderId,kind,kind==='estimat_vor_acknowledged'?'Приняты изменения живой ВОР EstiMat':'Сформирован выпуск живой ВОР EstiMat',
      c.actor.name??'Пользователь',c.actor.role])
    writable(signal)
  }
  async function replay(tx,key,fingerprint) {
    return replayOf((await tx.query('select osp_private.estimat_release_replay($1,$2,$3) as r',[key,fingerprint,at()])).rows[0].r)
  }
  async function claim(who,link,key,fingerprint,signal,deadlineAt,assertCreate) {
    // Повтор готового ответа не является записью. В том же снимке SQL проверяет
    // реального actor, ready и текущий/исторический охват.
    const existing=await db.read(who,tx=>replay(tx,key,fingerprint),readOpts(signal,deadlineAt))
    if (existing) return {replay:existing}
    // Не проверяем live/S3/барьер перед read-only replay. Новая аренда
    // невозможна под выключенной интеграцией, даже после ожидания пула.
    activeWrite(signal,deadlineAt,assertCreate)
    return db.write(who,async tx=>{
      activeWrite(signal,deadlineAt,assertCreate)
      const c=await context(tx,link,signal)
      const args=[c.actor.id,key]
      let row=(await tx.query(`select link_id as "linkId",request_sha256 as fingerprint,claim_id as "claimId",
        lease_until as "leaseUntil",expires_at as "expiresAt",expires_at<=clock_timestamp() as "dbExpired",release_id as "releaseId"
        from osp_private.estimat_release_requests where actor_id=$1 and idempotency_key=$2 for update`,args)).rows[0]
      if (row&&date(row.expiresAt)<=at()&&(row.leaseUntil?date(row.leaseUntil)<=at():row.dbExpired)) {
        writable(signal);await tx.query('delete from osp_private.estimat_release_requests where actor_id=$1 and idempotency_key=$2',args)
        row=null
      }
      if (row) {
        if (row.fingerprint!==fingerprint||row.linkId!==link) throw fail('idempotency_conflict')
        if (!row.leaseUntil) {
          const done=await replay(tx,key,fingerprint)
          if (!done) throw fail('release_not_found')
          alive(signal);return {replay:done}
        }
        if (date(row.leaseUntil)>at()) throw fail('idempotency_in_progress')
        if (row.releaseId) {
          writable(signal);await tx.query("update osp_private.estimat_vor_releases set status='failed' where id=$1 and status='pending'",[row.releaseId])
        }
      }
      const claimId=randomUUID(),lease=future(LEASE_MS),expiry=future(DAY)
      writable(signal)
      const res=await tx.query(`insert into osp_private.estimat_release_requests(actor_id,idempotency_key,link_id,request_sha256,claim_id,lease_until,expires_at)
        values($1,$2,$3,$4,$5,$6,$7) on conflict(actor_id,idempotency_key) do update set claim_id=excluded.claim_id,
        lease_until=excluded.lease_until,expires_at=greatest(estimat_release_requests.expires_at,excluded.expires_at),release_id=null
        where estimat_release_requests.claim_id=$8 and estimat_release_requests.lease_until<=$9`,
      [...args,link,fingerprint,claimId,lease,expiry,row?.claimId??null,at()])
      if (res.rowCount!==1) {
        // Два разных объекта не держат общий advisory. Конфликт PK мог
        // появиться уже после SELECT; классифицируем по настоящему отпечатку.
        const winner=(await tx.query('select link_id,request_sha256,lease_until from osp_private.estimat_release_requests where actor_id=$1 and idempotency_key=$2',args)).rows[0]
        if(winner&&(winner.link_id!==link||winner.request_sha256!==fingerprint))throw fail('idempotency_conflict')
        if(winner&&!winner.lease_until) {
          const done=await replay(tx,key,fingerprint)
          if(done){alive(signal);return {replay:done}}
        }
        throw fail('idempotency_in_progress')
      }
      writable(signal)
      return {context:c,actorId:c.actor.id,key,claimId,lease}
    },writeOpts(signal,deadlineAt,{active:true,assertCreate}))
  }
  async function lockClaim(tx,c,signal) {
    const r=(await tx.query(`select release_id as "releaseId" from osp_private.estimat_release_requests
      where ${REQUEST} and lease_until>$4 for update`,[...claimArgs(c),at()])).rows[0]
    writable(signal)
    if (!r) throw fail('idempotency_in_progress')
    return r
  }
  async function finish(tx,c,result,signal) {
    writable(signal)
    const r=await tx.query(`update osp_private.estimat_release_requests set release_id=$4,lease_until=null,http_status=$5,
      response=$6::jsonb,expires_at=greatest(expires_at,$7::timestamptz,clock_timestamp()+interval '24 hours') where ${REQUEST} and lease_until>$8`,
    [...claimArgs(c),result.body.releaseId,result.httpStatus,JSON.stringify(result.body),future(DAY),at()])
    if(r.rowCount!==1)throw fail('idempotency_in_progress')
    writable(signal)
    return result
  }
  async function pointToRelease(tx,c,row,signal) {
    if (c.lastReleaseId===row.releaseId&&c.ackBasisId===row.basisId) return c.targetVersion
    writable(signal)
    await tx.query('update osp_private.estimat_vor_links set last_release_id=$2,ack_basis_id=$3 where id=$1',[c.linkId,row.releaseId,row.basisId])
    writable(signal)
    const v=(await tx.query('update osp_private.tender_vor_slots set row_version=row_version+1 where id=$1 returning row_version::text as version',[c.slotId])).rows[0].version
    await audit(tx,c,'estimat_vor_released',signal)
    return v
  }
  async function prepare(who,c,expected,batch,result,request,signal,deadlineAt,assertCreate,workbookHold) {
    return db.write(who,async tx=>{
      const current=await context(tx,c.context.linkId,signal)
      if (!same(current,c.context)) throw fail('target_version_conflict')
      await lockClaim(tx,c,signal)
      const ready=(await tx.query(READY,[current.linkId,current.slotId,expected,gen])).rows[0]
      if (ready) {
        // Проверяем новый ответ и только затем переиспользуем готовый выпуск.
        response(ready,current,current.targetVersion,200)
        await saveProof(tx,current,expected,result,request,signal)
        const version=await pointToRelease(tx,current,ready,signal)
        return {done:await finish(tx,c,response(ready,current,version,200),signal)}
      }
      const pending=(await tx.query(`select r.id,o.lease_until as "leaseUntil" from osp_private.estimat_vor_releases r
        left join osp_private.estimat_release_orphans o on o.release_id=r.id
        where r.link_id=$1 and r.content_token=$2 and r.generator_version=$3 and r.status='pending'`,[current.linkId,expected,gen])).rows
      for (const p of pending) {
        if (!p.leaseUntil||date(p.leaseUntil)>at()) throw fail('idempotency_in_progress')
        writable(signal);await tx.query("update osp_private.estimat_vor_releases set status='failed' where id=$1 and status='pending'",[p.id])
      }
      const releaseId=randomUUID(),key=keyOf(current.tenderId,current.slotId,releaseId)
      writable(signal)
      const p=(await tx.query(`insert into osp_private.estimat_vor_releases(id,slot_id,link_id,seq,content_token,generator_version,s3_key,batch_id,created_by)
        values($1,$2,$3,(select coalesce(max(seq),0)+1 from osp_private.estimat_vor_releases where slot_id=$2),$4,$5,$6,$7,$8)
        returning seq,created_at as "createdAt"`,[releaseId,current.slotId,current.linkId,expected,gen,key,batch,current.actor.id])).rows[0]
      writable(signal)
      await tx.query(`insert into osp_private.estimat_release_orphans(release_id,tender_id,slot_id,s3_key,lease_until,next_due_at,retain_until)
        values($1,$2,$3,$4,$5,$6,$7)`,[releaseId,current.tenderId,current.slotId,key,c.lease,future(HOUR),future(7*DAY)])
      writable(signal)
      const r=await tx.query(`update osp_private.estimat_release_requests set release_id=$4 where ${REQUEST} and lease_until>$5`,
        [...claimArgs(c),releaseId,at()])
      if(r.rowCount!==1)throw fail('idempotency_in_progress')
      writable(signal)
      return {releaseId,key,...p}
    },writeOpts(signal,deadlineAt,{active:true,assertCreate,holdUntil:holdBoth(request.holdUntil,workbookHold),reportCommitUncertain:true}))
  }

  async function failClaim(c,signal) {
    if(blocked(signal))return
    const opts={statementTimeoutMs:3000,queryWatchdogMs:5000,deadlineAt:performance.now()+5000,signal,canStart:()=>!blocked(signal)}
    // Только собственная аренда. Новый владелец после takeover не пострадает.
    const id=await db.write(null,async tx=>{
      if(blocked(signal))return null
      const r=(await tx.query(`update osp_private.estimat_release_requests set lease_until=$4 where ${REQUEST}
        returning release_id as "releaseId"`,[...claimArgs(c),at()])).rows[0]
      writable(signal)
      return r?.releaseId??null
    },opts)
    // Отдельная короткая транзакция: не держим request при ожидании release,
    // иначе каскад физического удаления тендера (release -> request) мог
    // вступить в дедлок. Аренда уже снята; новый claim не использует старый id.
    if(id&&!blocked(signal))await db.write(null,async tx=>{
      writable(signal)
      await tx.query("update osp_private.estimat_vor_releases set status='failed' where id=$1 and status='pending'",[id])
      writable(signal)
    },opts)
  }
  const compensations=new Set()
  async function compensate(c,deadlineAt) {
    const job=failClaim(c,cleanupSignal()).catch(()=>{})
    compensations.add(job);void job.then(()=>compensations.delete(job))
    const wait=remainingBudget(deadlineAt)
    // Снятие собственной аренды остаётся ограниченной служебной работой,
    // даже если HTTP срок уже закончился. Остановка приложения её дожидается.
    if(wait<=0)return
    if(!Number.isFinite(wait)){await job;return}
    let timer
    try{await Promise.race([job,new Promise(resolve=>{timer=setTimeout(resolve,Math.max(1,Math.ceil(wait)))})])}
    finally{clearTimeout(timer)}
  }
  // reserveMs — резерв на шаги после обращения к S3: срок вызова — min(PUT_MS, остаток − резерв); нет и резерва — release_deadline до вызова.
  async function storageCall(fn,signal,deadlineAt,holdUntil,reserveMs=0) {
    alive(signal,deadlineAt)
    const room=remainingBudget(deadlineAt)-reserveMs
    if(reserveMs>0&&room<=0)throw fail('release_deadline')
    const combined=AbortSignal.any([AbortSignal.timeout(Math.min(PUT_MS,Math.max(1,Math.ceil(room)))),...(signal?[signal]:[]),...(runtime.abortSignal?[runtime.abortSignal]:[])])
    let detach,settled=false
    const work=Promise.resolve().then(()=>{if(combined.aborted)throw fail('storage_unavailable');return fn(combined)})
    void work.then(()=>{settled=true},()=>{settled=true})
    const cancelled=new Promise((_,reject)=>{
      const abort=()=>reject(fail('storage_unavailable'))
      detach=()=>combined.removeEventListener('abort',abort)
      if(combined.aborted)abort();else combined.addEventListener('abort',abort,{once:true})
    })
    try{
      const result=await Promise.race([work,cancelled]);alive(signal,deadlineAt)
      if(combined.aborted)throw fail('storage_unavailable')
      return result
    }catch{
      // Если транспорт ещё удерживает книгу после отмены, оба разрешения
      // памяти остаются за фактической работой. Ledger очистит поздний PUT.
      if(!settled)holdUntil?.(work)
      alive(signal,deadlineAt);throw fail('storage_unavailable')
    }finally{detach?.()}
  }
  async function readFresh(claim,expected,signal,deadlineAt,assertCreate,consume) {
    // Transport оборачивает отказ onRequest после rate limiter. Сохраняем
    // только конкретный собственный отказ этой проверки, не интерпретируем
    // произвольную внешнюю ошибку как доверенный код внутренней операции.
    let refusal
    try {
      checkLease(claim,signal,deadlineAt,assertCreate)
      return await runtime.readContent(claim.context.sourceVorId,
        {expectedToken:expected,etag:null,deadlineMs:Math.min(12_000,Math.max(1,Math.floor(remainingBudget(deadlineAt)))),signal,canStart:()=>{
          try {
            checkLease(claim,signal,deadlineAt,assertCreate)
            reserveRaw() // после FIFO и непосредственно перед HTTP
            return true
          } catch(err) {
            if(err instanceof EstimatReleaseError)refusal=err
            throw err
          }
        }},async(result,request)=>{
          checkLease(claim,request.signal,deadlineAt,assertCreate)
          if(result.notModified||!result.data)throw fail('estimat_unavailable')
          sourceCheck(result.data,claim.context,expected)
          return consume(result,request)
        })
    } catch(err) {
      throw refusal??err
    }
  }

  // Итог дочерней проверки книги → исключение или годная сводка. В журнал — только коды, виды, номера строк и признаки.
  // processMs — срок, фактически данный процессу проверки; sizeBytes — размер книги (ожидаемое время проверки).
  function judge(verdict,expectation,{processMs,sizeBytes}) {
    const v=verdict&&typeof verdict==='object'?verdict:{}
    const count=n=>Number.isSafeInteger(n)&&n>=0?n:null, flag=b=>typeof b==='boolean'?b:null
    const facts={generation:count(v.generation),orderDiffers:flag(v.orderDiffers),revisionMatches:flag(v.revisionMatches),processMs:count(Math.round(processMs))}
    if (v.code==='aborted') throw fail('integration_disabled')
    if (v.ok===true&&v.code===null) {
      const named=expectation.rows.some(r=>!r.nameEmpty)
      // Сводка должна быть согласована с ожиданием: «пусто» ⇔ в снимке нет строк с наименованием ⇔ publicationError='empty'.
      if (typeof v.empty!=='boolean'||v.empty===named||!PUBLICATION_ERRORS.has(v.publicationError??null)
          ||v.empty!==(v.publicationError==='empty')) {
        journal('warn',{code:'verification_failed',kind:'summary_inconsistent',...facts},'estimat: книга выпуска — несогласованная сводка проверки')
        throw fail('verification_failed')
      }
      journal('info',{...facts,empty:v.empty,workPositions:count(v.workPositions),materialPositions:count(v.materialPositions),
        structureRows:count(v.structureRows),supplyPositions:count(v.supplyPositions),publicationError:v.publicationError??null},
      'estimat: книга выпуска проверена')
      return {empty:v.empty,publicationError:v.publicationError??null}
    }
    if (v.code==='unsupported_content') {
      const kpRow=Number.isInteger(v.details?.kpRow)?v.details.kpRow:null,reason=SKIP_REASONS.has(v.details?.reason)?v.details.reason:null
      journal('warn',{code:'unsupported_content',kpRow,reason,...facts},'estimat: книга выпуска — строку «КП» не читает кабинет подрядчика')
      throw fail('unsupported_content',v.details)
    }
    const kind=typeof v.mismatch?.kind==='string'&&/^[a-z_]{1,40}$/.test(v.mismatch.kind)?v.mismatch.kind:null
    const kpRow=Number.isInteger(v.mismatch?.kpRow)?v.mismatch.kpRow:null
    journal('warn',{code:'verification_failed',kind,kpRow,...facts},'estimat: книга выпуска не прошла проверку')
    // Нехватка памяти — книга слишком тяжела для кабинета: постоянный отказ. Срок процесса — только при щедром сроке (≥ 60 с и ≥ 2 ×
    // ожидаемого по размеру): на коротком, урезанном остатком сроке `timeout` «тяжесть» не доказывает — временный отказ «повторите».
    const generous=processMs>=Math.max(HEAVY_TIMEOUT_MS,2*expectedCheckMs(sizeBytes))
    throw fail(v.code==='verification_failed'&&(kind==='memory'||(kind==='timeout'&&generous))?'book_too_heavy':'verification_failed')
  }

  // Книга EstiMat → проверка → своя копия в S3. После первого /content (его FIFO уже свободен), внутри ресурса книг.
  // FIFO содержимого занято только на время дочерней проверки: скачивание книги и PUT/HEAD идут без него.
  // → { fileSha256, fileSize, empty, publicationError, bookCheckedAt }
  async function bookStage(c,prepared,expected,signal,deadlineAt,assertCreate,workbookHold) {
    const room=reserve=>remainingBudget(deadlineAt)-reserve
    const bookRoom=()=>{
      const left=room(RESERVE_AFTER_BOOK)
      if (left<MIN_BOOK_MS) throw fail('release_deadline')
      return Math.max(1,Math.floor(Math.min(bookTimeoutMs(),left)))
    }
    bookRoom() // остаток меньше резерва — отказ до паузы и до запроса книги
    await paceSecond(c,prepared.firstCheckedAt,signal,deadlineAt,assertCreate)
    const deadlineMs=bookRoom()
    let read=await runtime.readBook(c.context.sourceVorId,{expectedToken:expected,signal,deadlineMs,canStart:()=>{
      checkLease(c,signal,deadlineAt,assertCreate)
      reserveNew(2*bookMaxBytes()+6*maxBytes) // буфер книги + копия в IPC + параллельный полный декод /content
      return true
    }})
    let bytes=read.bytes
    const bookCheckedAt=date(read.checkedAt??prepared.firstCheckedAt)
    try {
      // Пустое тело или не xlsx — сбой ответа EstiMat; только тело больше предела — «слишком велика».
      if (!(bytes instanceof Uint8Array)||!bytes.byteLength) throw fail('estimat_unavailable')
      if (bytes.byteLength>bookMaxBytes()) throw fail('source_too_large')
      if (!isZip(bytes)) throw fail('estimat_unavailable')
      if (read.contentToken!==expected) throw changed(read.contentToken)
      read=null
      // Книга заведомо тяжелее предела памяти проверки — повтор не поможет: сразу постоянный отказ (без очереди и без процесса).
      if (bytes.byteLength>HEAVY_BOOK_MIB*MiB) {
        journal('warn',{code:'book_too_heavy',kind:'heavy_by_size',sizeMiB:Math.round(bytes.byteLength/MiB*10)/10},
          'estimat: книга выпуска больше предела проверки по памяти')
        throw fail('book_too_heavy')
      }
      checkLease(c,signal,deadlineAt,assertCreate)
      // В очередь встаём, только если после ожидания останется время на саму проверку (ожидаемое по размеру), иначе — без ожидания.
      const queueRoom=room(RESERVE_AFTER_CHECK)-expectedCheckMs(bytes.byteLength)
      if (queueRoom<=0) throw fail('release_deadline')
      // FIFO содержимого — только вокруг проверки. Срок withContent ограничивает ожидание очереди (endDeadline сразу после захвата):
      // срок самой проверки — у процесса (deadlineAt), а не у семафора. Не вошли в колбэк к сроку ожидания — очередь занята.
      let entered=false,processMs=0
      let verdict
      try {
        verdict=await runtime.withContent(async(fullSignal,endDeadline,_checkDeadline,contentHold)=>{
          endDeadline()
          entered=true
          checkLease(c,fullSignal,deadlineAt,assertCreate)
          reserveNew(checkMemoryMiB(bytes.byteLength)*MiB+2*bytes.byteLength) // процесс по размеру книги (замер) + копия байтов и буферы распаковки (запас)
          const left=room(RESERVE_AFTER_CHECK)
          if (left<expectedCheckMs(bytes.byteLength)) throw fail('release_deadline')
          processMs=Math.min(ESTIMAT_BOOK_CHECK_TIMEOUT_MS,left)
          return checkBook(bytes,prepared.expectation,{signal:fullSignal,deadlineAt:performance.now()+processMs,hold:holdBoth(contentHold,workbookHold)})
        },{signal,deadlineMs:Math.max(1,Math.floor(Math.min(CHECK_QUEUE_MS,queueRoom)))})
      } catch(err) {
        throw !entered&&err?.code==='timeout'?fail('release_busy'):err
      }
      const checked=judge(verdict,prepared.expectation,{processMs,sizeBytes:bytes.byteLength})
      // Своя копия: байты EstiMat как есть. PUT/HEAD — уже без FIFO; срок каждого вызова — min(PUT_MS, остаток − RESERVE_AFTER_PUT).
      const fileSha256=sha(bytes),fileSize=bytes.byteLength
      writable(signal)
      checkLease(c,signal,deadlineAt,assertCreate)
      await storageCall(s=>storage.put({key:prepared.key,bytes,sha256:fileSha256,signal:s}),signal,deadlineAt,workbookHold,RESERVE_AFTER_PUT)
      writable(signal)
      checkLease(c,signal,deadlineAt,assertCreate)
      const head=await storageCall(s=>storage.head({key:prepared.key,signal:s}),signal,deadlineAt,workbookHold,RESERVE_AFTER_PUT)
      if (head?.size!==fileSize||head.sha256!==fileSha256) throw fail('storage_unavailable')
      writable(signal)
      return {fileSha256,fileSize,empty:checked.empty,publicationError:checked.publicationError,bookCheckedAt}
    } finally {bytes=null;read=null}
  }

  return {
    async acknowledge(who,linkId,{expectedContentToken,signal,deadlineAt}={}) {
      return guarded(async()=>{
        const link=uuid(linkId),expected=token(expectedContentToken)
        alive(signal,deadlineAt)
        const operation=operationSignal(signal,Number.isFinite(remainingBudget(deadlineAt))?Math.max(1,Math.ceil(remainingBudget(deadlineAt))):undefined)
        return withWorkbookResource(workbookHold=>runtime.withContent(async (fullSignal,endDeadline,_checkDeadline,contentHold)=>{
          endDeadline() // предел ожидания семафора, не таймер после COMMIT
          return db.write(who,async tx=>{
          activeWrite(fullSignal,deadlineAt)
          const c=await context(tx,link,fullSignal)
          const {data}=await snapshotFromCache(tx,c,expected,fullSignal)
          activeWrite(fullSignal,deadlineAt)
          const b=await insertBasis(tx,c,buildEstimatBasis(data),'ack',fullSignal)
          writable(fullSignal)
          await tx.query('update osp_private.estimat_vor_links set ack_basis_id=$2 where id=$1',[link,b.id])
          await audit(tx,c,'estimat_vor_acknowledged',fullSignal)
          activeWrite(fullSignal,deadlineAt)
          return {linkId:link,acknowledgedToken:expected,acknowledgedAt:date(b.createdAt).toISOString()}
          },writeOpts(fullSignal,deadlineAt,{active:true,holdUntil:holdBoth(contentHold,workbookHold),reportCommitUncertain:true}))
        },{signal:operation,deadlineMs:Math.min(15_000,Math.max(1,Math.floor(remainingBudget(deadlineAt))))}),
        {signal:operation,waitMs:Math.min(15_000,Math.max(1,Math.floor(remainingBudget(deadlineAt))))})
      })
    },
    async formRelease(who,linkId,{expectedContentToken,idempotencyKey,batchId=null,signal,deadlineAt,assertCreate}={}) {
      return guarded(async()=>{
        const link=uuid(linkId),expected=token(expectedContentToken),key=uuid(idempotencyKey),batch=batchId===null?null:uuid(batchId)
        const fingerprint=sha(JSON.stringify([link,expected,batch]))
        alive(signal,deadlineAt)
        const c=await claim(who,link,key,fingerprint,signal,deadlineAt,assertCreate)
        if(c.replay)return c.replay
        if(forming) {
          await compensate(c,deadlineAt)
          throw fail('release_busy')
        }
        forming=true
        try {
          const remaining=Math.min(date(c.lease)-at(),remainingBudget(deadlineAt))
          if(remaining<=0)throw fail('integration_disabled')
          const operation=operationSignal(signal,Math.ceil(remaining))
          return await withWorkbookResource(async workbookHold=>{
          checkLease(c,operation,deadlineAt,assertCreate)
          reserveRaw()
          const prepared=await readFresh(c,expected,operation,deadlineAt,assertCreate,async(result,request)=>{
            const pending=await prepare(who,c,expected,batch,result,request,request.signal,deadlineAt,assertCreate,workbookHold)
            if(pending.done)return pending
            checkLease(c,request.signal,deadlineAt,assertCreate)
            const priceToken=result.data.priceToken
            reserveCheck()
            // Только лёгкая работа под FIFO: снимок для базиса и ожидание якоря книги; книга и проверка — после него.
            const snapshot=createSnapshot(result.data)
            const snapshotSha256=sha(JSON.stringify(snapshot))
            const expectation=estimatBookExpectation(result.data)
            result.data=null // убираем исходный DTO из удерживаемого runtime результата
            checkLease(c,request.signal,deadlineAt,assertCreate)
            return {...pending,snapshot,priceToken,snapshotSha256,expectation,firstCheckedAt:date(request.checkedAt)}
          })
          if(prepared.done)return prepared.done
          // content №1 → книга → проверка → PUT/HEAD, затем второе чтение после книги. Не держим книгу и не входим рекурсивно в семафор.
          const stored=await bookStage(c,prepared,expected,operation,deadlineAt,assertCreate,workbookHold)
          prepared.expectation=null // ожидание якоря (по строке на позицию) больше не нужно
          reserveRaw()
          await paceSecond(c,stored.bookCheckedAt,operation,deadlineAt,assertCreate)
          reserveRaw()
          return await readFresh(c,expected,operation,deadlineAt,assertCreate,async(result,request)=>db.write(who,async tx=>{
            checkLease(c,request.signal,deadlineAt,assertCreate)
            const current=await context(tx,link,request.signal)
            if(!same(current,c.context))throw fail('target_version_conflict')
            const lease=await lockClaim(tx,c,request.signal)
            if(lease.releaseId!==prepared.releaseId)throw fail('idempotency_in_progress')
            const pending=(await tx.query("select id from osp_private.estimat_vor_releases where id=$1 and link_id=$2 and status='pending' for update",
              [prepared.releaseId,link])).rows[0]
            if(!pending)throw fail('target_version_conflict')
            await saveProof(tx,current,expected,result,request,request.signal)
            result.data=null
            const s=prepared.snapshot
            const basis=await insertBasis(tx,current,{contentToken:s.contentToken,priceToken:prepared.priceToken,hashSchemaVersion:s.hashSchemaVersion,
              sourceName:s.source.name,sourceArchived:s.source.archived,sourceDeletionMarked:s.source.deletionMarked,filters:s.filters,rows:s.rows},'release',request.signal)
            writable(request.signal)
            const updated=(await tx.query(`update osp_private.estimat_vor_releases set status='ready',basis_id=$2,
              file_sha256=$3,file_size=$4,snapshot_sha256=$5,publication_checked=true,publication_error=$6 where id=$1 and status='pending'
              returning id as "releaseId",seq,content_token as "contentToken",generator_version as "generatorVersion",
              file_size as "fileSize",created_at as "createdAt",published_at as "publishedAt",published_by as "publishedBy",
              s3_document_id as "s3DocumentId",basis_id as "basisId",s3_key as "s3Key",file_sha256 as "fileSha256",snapshot_sha256 as "snapshotSha256",
              publication_checked as "publicationChecked",publication_error as "publicationError"`,
            [prepared.releaseId,basis.id,stored.fileSha256,stored.fileSize,prepared.snapshotSha256,stored.publicationError])).rows[0]
            if(!updated)throw fail('target_version_conflict')
            writable(request.signal)
            const removed=await tx.query('delete from osp_private.estimat_release_orphans where release_id=$1',[prepared.releaseId])
            if(removed.rowCount!==1)throw fail('target_version_conflict')
            const version=await pointToRelease(tx,current,updated,request.signal)
            return finish(tx,c,response({...updated,empty:stored.empty},current,version,201),request.signal)
          },writeOpts(request.signal,deadlineAt,{active:true,assertCreate,holdUntil:holdBoth(request.holdUntil,workbookHold),reportCommitUncertain:true})))
          },{signal:operation,waitMs:Math.max(1,Math.min(45_000,Math.floor(remaining)))})
        } catch(err) {
          // Отмена клиента не отменяет короткое снятие собственной аренды.
          // Реальная остановка/барьер блокируют и эту запись; ledger остаётся.
          // Не заменяем исходный отказ вторичной ошибкой уборки.
          if(err?.code===DB_COMMIT_UNCERTAIN){
            // Возможно, ready/done уже сохранены. Только точное чтение
            // прежнего ответа с нынешними правами; не меняем чужую аренду.
            if(!signal?.aborted&&remainingBudget(deadlineAt)>0){
              try{const done=await db.read(who,tx=>replay(tx,key,fingerprint),readOpts(signal,deadlineAt));if(done)return done}catch{/* потерянный ответ */}
            }
            throw err
          }
          await compensate(c,deadlineAt)
          throw err
        } finally {forming=false}
      })
    },
    async downloadRelease(who,releaseId,{signal,deadlineAt}={}) {
      return guarded(async()=>{
        const id=uuid(releaseId);alive(signal,deadlineAt)
        const r=await db.read(who,async tx=>(await tx.query('select osp_private.estimat_release_download($1) as r',[id])).rows[0].r,readOpts(signal,deadlineAt))
        const key=keyOf(r.tenderId,r.slotId,id)
        if(r.s3Key!==key||r.releaseId!==id||!Number.isInteger(r.seq)||r.seq<1)throw fail('release_not_found')
        const fileName='ВОР — выпуск '+r.seq+'.xlsx'
        const url=await storageCall(s=>storage.sign({key,fileName,expiresIn:DOWNLOAD_SEC,signal:s}),signal,deadlineAt)
        alive(signal,deadlineAt)
        if(typeof url!=='string'||!url)throw fail('storage_unavailable')
        return {presigned_url:url,expires_in:DOWNLOAD_SEC,file_name:fileName}
      })
    },
    async idle(){while(compensations.size)await Promise.allSettled([...compensations])},
    async cleanupReleaseObjects({limit=20,signal,deadlineAt}={}) {
      return guarded(async()=>{
        if(!Number.isInteger(limit)||limit<1)throw fail('invalid_request')
        if(blocked(signal))return {examined:0,deleted:0}
        limit=Math.min(limit,20)
        const due=await db.read(null,async tx=>(await tx.query(`select release_id as id from osp_private.estimat_release_orphans
          where next_due_at<=$1 and lease_until<=$1 order by next_due_at,release_id limit $2`,[at(),limit])).rows,readOpts(signal,deadlineAt))
        let deleted=0,examined=0
        for(const {id} of due) {
          if(blocked(signal)||remainingBudget(deadlineAt)<=0)break
          const entry=await db.write(null,async tx=>{
            writable(signal)
            // Тот же порядок, что при завершении: выпуск -> журнал. После
            // failed выпуск уже не может стать ready, даже после запоздалого PUT.
            const r=(await tx.query('select status,created_at as "createdAt" from osp_private.estimat_vor_releases where id=$1 for update',[id])).rows[0]
            const o=(await tx.query(`select s3_key as key,tender_id as "tenderId",slot_id as "slotId",retain_until as "retainUntil"
              from osp_private.estimat_release_orphans where release_id=$1 and next_due_at<=$2 and lease_until<=$2 for update`,[id,at()])).rows[0]
            if(!o)return null
            writable(signal)
            if(r?.status==='ready') {
              await tx.query('delete from osp_private.estimat_release_orphans where release_id=$1',[id]);writable(signal);return null
            }
            if(r?.status==='pending') {
              if(date(r.createdAt)>future(-HOUR))return null
              await tx.query("update osp_private.estimat_vor_releases set status='failed' where id=$1 and status='pending'",[id])
            }
            if(o.key!==keyOf(o.tenderId,o.slotId,id))throw fail('verification_failed')
            writable(signal)
            // Блокируем второй такт на время попытки S3; при обрыве повторим.
            const nextDue=future(5*60_000)
            await tx.query('update osp_private.estimat_release_orphans set next_due_at=$2 where release_id=$1',[id,nextDue])
            writable(signal);return {...o,nextDue}
          },writeOpts(signal,deadlineAt))
          if(!entry||blocked(signal))continue
          examined++
          try {
            writable(signal)
            await storageCall(s=>storage.delete({key:entry.key,signal:s}),signal,deadlineAt)
            deleted++
            if(!blocked(signal))await db.write(null,async tx=>{
              writable(signal)
              // Успешно очищенный след повторяем в течение 7 суток:
              // неоднозначный ответ PUT может означать запоздалую запись.
              if(date(entry.retainUntil)<=at())await tx.query('delete from osp_private.estimat_release_orphans where release_id=$1 and next_due_at=$2',[id,entry.nextDue])
              else await tx.query('update osp_private.estimat_release_orphans set next_due_at=$3 where release_id=$1 and next_due_at=$2',[id,entry.nextDue,future(DAY)])
              writable(signal)
            },writeOpts(signal,deadlineAt))
          } catch{/* следующий такт повторяет удаление, без логирования ключа */}
        }
        if(!blocked(signal))await db.write(null,async tx=>{
          writable(signal)
          await tx.query(`delete from osp_private.estimat_release_requests where (actor_id,idempotency_key) in (
            select actor_id,idempotency_key from osp_private.estimat_release_requests where expires_at<=$1
              and (lease_until is null and expires_at<=clock_timestamp() or lease_until<=$1) order by expires_at,actor_id,idempotency_key limit $2 for update skip locked)`,[at(),limit])
          writable(signal)
        },writeOpts(signal,deadlineAt))
        return {examined,deleted}
      })
    },
  }
}
