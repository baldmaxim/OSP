// Э5b. Кэш строго одного ответа content, закрытая база Яндекса. Вызывающий держит
// общий семафор одного полного content на процесс (включая кодирование/распаковку).
// Ни один метод этого модуля не журналирует данные, цены, ETag или текст ошибки драйвера.
import { createHash } from 'node:crypto'
import { gzip, gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { validateVorContent } from './estimatVorContract.js'

const zip = promisify(gzip)
const unzip = promisify(gunzip)
const MAX_DEFAULT = 32 * 1024 * 1024
const MAX_LIMIT = 64 * 1024 * 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA = /^[0-9a-f]{64}$/
// Ровно один entity-tag, как требует HTTP: кавычки, необязательный W/, внутри
// только допустимые ASCII etagc. Не If-None-Match '*', не список тегов.
const ETAG = /^(?:W\/)?"[\x21\x23-\x7e]*"$/
const FAILURE_STATUS = new Set(['not_found', 'selection_unknown', 'forbidden', 'error'])
// Только машинные коды наших классов и согласованного контракта, никакого произвольного текста ответа.
const FAILURE_CODES = new Set([
  'not_found','source_not_found','selection_unknown','vor_selection_unknown','source_selection_unknown',
  'forbidden','scope','insufficient_scope','auth','api_token_required','api_token_invalid',
  'api_token_revoked','api_token_expired','rate_limited','database_busy','timeout','http','network',
  'invalid','invalid_response','validation_failed','rejected','state_conflict','too_large','source_too_large',
  'source_mismatch','project_mismatch','cache_corrupt','not_configured','aborted','estimat_unavailable','error',
])
const FORCE_FULL_CODES = new Set(['cache_corrupt','too_large','source_too_large'])
const messages = Object.freeze({
  cache_corrupt: 'Кэш живой ВОР повреждён',
  too_large: 'Содержимое живой ВОР превышает допустимый размер',
  source_mismatch: 'Ответ не принадлежит запрошенному источнику ВОР',
  invalid: 'Некорректные данные живой ВОР',
})
export class EstimatLiveStoreError extends Error {
  constructor(code) {
    super(messages[code] || messages.invalid)
    this.name = 'EstimatLiveStoreError'
    this.code = code
  }
}
const fault = code => new EstimatLiveStoreError(code)
const digest = payload => createHash('sha256').update(payload).digest('hex')
const bounds = n => {
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_LIMIT) throw fault('invalid')
  return n
}
// Сжатый несжимаемый поток может быть немного длиннее JSON. Запас ограничен независимо от заголовка gzip.
const compressedLimit = n => n + 65536
function verifyCompressed(payload, hash, maxBytes) {
  if (!Buffer.isBuffer(payload) || payload.length < 1 || typeof hash !== 'string' || !SHA.test(hash)) throw fault('cache_corrupt')
  if (payload.length > compressedLimit(maxBytes)) throw fault('too_large')
  if (digest(payload) !== hash) throw fault('cache_corrupt')
}
const validated = (data, code) => {
  try { return validateVorContent({ data }) } catch { throw fault(code) }
}

export async function encodeEstimatContent(data, maxBytes = MAX_DEFAULT) {
  const max = bounds(maxBytes)
  validated(data, 'invalid')
  let json
  try { json = JSON.stringify(data) } catch { throw fault('invalid') }
  if (typeof json !== 'string') throw fault('invalid')
  if (Buffer.byteLength(json, 'utf8') > max) throw fault('too_large')
  let payload
  try { payload = await zip(json, { maxOutputLength: compressedLimit(max) }) } catch { throw fault('too_large') }
  return { payload, payloadSha256: digest(payload) }
}

export async function decodeEstimatContent(payload, hash, maxBytes = MAX_DEFAULT) {
  const max = bounds(maxBytes)
  verifyCompressed(payload, hash, max)
  let raw
  try { raw = await unzip(payload, { maxOutputLength: max }) } catch (err) {
    throw fault(err?.code === 'ERR_BUFFER_TOO_LARGE' ? 'too_large' : 'cache_corrupt')
  }
  let data
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) } catch { throw fault('cache_corrupt') }
  return validated(data, 'cache_corrupt')
}

const uuidOf = v => {
  if (typeof v !== 'string' || v.length !== 36 || !UUID.test(v)) throw fault('invalid')
  return v.toLowerCase()
}
const identityOf = (v, sourceKey = 'sourceVorId') => ({
  sourceVorId: uuidOf(v?.[sourceKey]), projectId: uuidOf(v?.projectId), estimateId: uuidOf(v?.estimateId),
})
const identityParams = v => [v.sourceVorId, v.projectId, v.estimateId]
const sameIdentity = (a, b) => a.sourceVorId === b.sourceVorId && a.projectId === b.projectId && a.estimateId === b.estimateId
// SHA защищает сжатый DTO, но отдельно проверяем согласованность указателей/шапки:
// ошибка записи метаданных не должна сделать другой снимок «актуальным», даже по 304.
function checkSnapshot(data, ids, source, priceToken) {
  if (!source?.hasPayload || !sameIdentity(identityOf(data, 'vorId'), ids)
    || source.contentToken !== data.contentToken || priceToken !== data.priceToken
    || source.hashSchemaVersion !== data.hashSchemaVersion || source.name !== data.name
    || source.archived !== data.archived || source.deletionMarked !== data.deletionMarked
    || (source.currentRevisionId?.toLowerCase() ?? null) !== (data.currentRevision?.id.toLowerCase() ?? null)) throw fault('cache_corrupt')
}
const timestamp = value => {
  if (!(value instanceof Date) && typeof value !== 'number' && typeof value !== 'string') throw fault('invalid')
  const date = value instanceof Date ? value : new Date(value)
  if (value == null || !Number.isFinite(date.getTime())) throw fault('invalid')
  return date
}
const intervalOf = value => {
  if (!Number.isInteger(value) || value < 60 || value > 1800) throw fault('invalid')
  return value
}
// JS-якорь $ допускает позицию перед завершающим переводом строки; последняя кавычка обязательна.
const validEtag = value => typeof value === 'string' && value.length <= 200 && value.endsWith('"') && ETAG.test(value)
const etagOf = (value, code = 'invalid') => {
  if (value == null) return null
  if (!validEtag(value)) throw fault(code)
  return value
}
const weakMatch = (a, b) => a.replace(/^W\//, '') === b.replace(/^W\//, '')

// Только реальные актуальные связи из одной общей SQL-модели (20270321).
const ELIGIBLE = `select case when bool_and(tender_status='Приостановка тендера') then 3 else 1 end as multiplier
  from osp_private.estimat_live_current_links
  where source_vor_id=$1 and project_id=$2 and estimate_id=$3
  having count(*)>0`
const DUE = `select x.source_vor_id as "sourceVorId", x.project_id as "projectId", x.estimate_id as "estimateId",
    case when x.payload is null or x.force_full then null else x.etag end as etag,
    x.payload is not null as "hasPayload", k.multiplier as "intervalMultiplier"
  from osp_private.estimat_live_sources x
  join lateral (select case when bool_and(c.tender_status='Приостановка тендера') then 3 else 1 end as multiplier
    from osp_private.estimat_live_current_links c where c.source_vor_id=x.source_vor_id
      and c.project_id=x.project_id and c.estimate_id=x.estimate_id having count(*)>0) k on true
  where x.next_due_at<=$1 and (x.retry_after_until is null or x.retry_after_until<=$1)
  order by x.next_due_at, x.source_vor_id limit $2`
const FRESH = '(checked_at is null or checked_at<$4)'
const LOCK = `select etag,payload is not null as "hasPayload",fail_count as "failCount",retry_after_until as "retryAfterUntil",
    force_full as "forceFull"`
const TARGET = `from osp_private.estimat_live_sources where source_vor_id=$1 and project_id=$2 and estimate_id=$3 and ${FRESH} for update`
// После долгой проверки/ожидания источник мог лишиться последней действующей связи.
// Повторяем полную проверку В САМОЙ записи, не запирая публичные ряды после источника.
const STILL_CURRENT = `exists(select 1 from osp_private.estimat_live_current_links c
  where c.source_vor_id=$1 and c.project_id=$2 and c.estimate_id=$3)`
const UPSERT = `insert into osp_private.estimat_live_sources as x
  (source_vor_id,project_id,estimate_id,checked_at,etag,content_token,price_token,hash_schema_version,current_revision_id,
   name,archived,deletion_marked,next_due_at,payload,payload_sha256,status,error_code,ok_at,fail_count,retry_after_until,force_full)
  values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'ok',null,$4,0,null,false)
  on conflict (source_vor_id) do update set checked_at=excluded.checked_at,etag=excluded.etag,
    content_token=excluded.content_token,price_token=excluded.price_token,hash_schema_version=excluded.hash_schema_version,
    current_revision_id=excluded.current_revision_id,name=excluded.name,archived=excluded.archived,deletion_marked=excluded.deletion_marked,
    next_due_at=excluded.next_due_at,payload=excluded.payload,payload_sha256=excluded.payload_sha256,
    status='ok',error_code=null,ok_at=excluded.ok_at,fail_count=0,retry_after_until=null,force_full=false
  where x.project_id=excluded.project_id and x.estimate_id=excluded.estimate_id
    and (x.checked_at is null or x.checked_at<excluded.checked_at)
  returning source_vor_id`
// Один финальный снимок для eligibility и интервала: смешанный источник опрашивается нормально,
// но если все его тендеры приостановили за время запроса/распаковки, срок увеличивается втрое.
const SAVE = `with eligible as materialized (${ELIGIBLE})
  update osp_private.estimat_live_sources set checked_at=$4,etag=$5,content_token=$6,price_token=$7,
    hash_schema_version=$8,current_revision_id=$9,name=$10,archived=$11,deletion_marked=$12,
    next_due_at=$13::timestamptz + ($16::integer * eligible.multiplier) * interval '1 second',
    payload=$14,payload_sha256=$15,status='ok',error_code=null,ok_at=$4,fail_count=0,retry_after_until=null,force_full=false
  from eligible where source_vor_id=$1 and project_id=$2 and estimate_id=$3 and ${FRESH}`
const NOT_MODIFIED = `with eligible as materialized (${ELIGIBLE})
  update osp_private.estimat_live_sources set checked_at=$4,ok_at=$4,etag=$5,
    next_due_at=$6::timestamptz + ($7::integer * eligible.multiplier) * interval '1 second',
    status='ok',error_code=null,fail_count=0,retry_after_until=null
  from eligible where source_vor_id=$1 and project_id=$2 and estimate_id=$3 and ${FRESH} and not force_full`
const FAILURE = `update osp_private.estimat_live_sources set checked_at=$4,status=$5,error_code=$6,
    fail_count=$7,next_due_at=$8,retry_after_until=$9,force_full=force_full or $10
  where source_vor_id=$1 and project_id=$2 and estimate_id=$3 and ${FRESH} and ${STILL_CURRENT}`

// Запрещено отдавать data напрямую из маршрута: это полный проверенный DTO, включая цены.
// readLink возвращает ровно один снимок для внутренней проекции/диффа. readTender — только метаданные.
export function createEstimatLiveStore({ db, now = Date.now, maxBytes = MAX_DEFAULT, isReadOnly = () => true }) {
  if (!db || typeof now !== 'function' || typeof isReadOnly !== 'function') throw fault('invalid')
  const max = bounds(maxBytes)
  const maxPayload = compressedLimit(max)
  // Барьер может измениться, пока ждём кодек, соединение или ряд. Ошибка проверки — тоже
  // закрыто на запись; уже начатая SQL-команда завершится атомарно, новая не стартует.
  const blocked = raw => {
    if (raw.signal?.aborted) return true
    try { return Boolean(isReadOnly()) } catch { return true }
  }
  const at = () => timestamp(now())
  const optionsOf = ({ checkedAt, intervalSec = 300 } = {}) => ({
    checkedAt: timestamp(checkedAt), intervalSec: intervalOf(intervalSec),
  })
  // checkedAt отмечает начало попытки (защита от опоздавшего ответа); отсрочка считается от
  // фактического момента сохранения результата, иначе долгий запрос срежет Retry-After.
  const baseAt = opts => timestamp(Math.max(at().getTime(), opts.checkedAt.getTime()))
  const dueAt = (opts, multiplier) => timestamp(baseAt(opts).getTime() + opts.intervalSec * multiplier * 1000)
  const successParams = (target, data, opts, etag, encoded, nextDue) => [
    ...identityParams(target), opts.checkedAt, etag, data.contentToken, data.priceToken, data.hashSchemaVersion,
    data.currentRevision?.id ?? null, data.name, data.archived, data.deletionMarked, nextDue,
    encoded.payload, encoded.payloadSha256,
  ]
  // Порядок: запираем только существующую строку источника, затем отдельный свежий снимок
  // условий актуальности. Не запираем публичный тендер/объект ПОСЛЕ строки источника.
  // Полностью исчезнувший кэш никогда не создаётся результатом опроса.
  async function lockCurrent(tx, target, opts, withPayload = false) {
    const args = [...identityParams(target), opts.checkedAt]
    // Буфер не должен даже попасть в pg-драйвер, если он больше текущего предела.
    const snapshot = withPayload ? `,case when octet_length(payload)<=$5::integer then payload else null end as payload,
      octet_length(payload) as "payloadLength",payload_sha256 as "payloadSha256",content_token as "contentToken",
      price_token as "priceToken",hash_schema_version as "hashSchemaVersion",current_revision_id as "currentRevisionId",
      name,archived,deletion_marked as "deletionMarked" ` : ' '
    const row = (await tx.query(LOCK + snapshot + TARGET, withPayload ? [...args,maxPayload] : args)).rows[0]
    if (!row) return null
    const current = (await tx.query(ELIGIBLE, identityParams(target))).rows[0]
    return current ? { ...row, args } : null
  }

  return {
    async listDue({ limit = 20 } = {}) {
      if (!Number.isInteger(limit) || limit < 1) throw fault('invalid')
      return db.read(null, async tx => (await tx.query(DUE, [at(), Math.min(limit, 20)])).rows
        .map(row => ({ ...row, etag: validEtag(row.etag) ? row.etag : null })))
    },
    // Э6: строго в транзакции, уже проверенной через edit helper под реальным actor,
    // затем tx.mark('internal'). Здесь отметку не выставляем и НЕ разрешаем отдельный unlinked импорт;
    // привязка и сохранение снимка входят в один COMMIT. false: уже записана более новая проверка —
    // вызывающий обязан проверить конфликт, а не создать связь по устаревшему expectedToken.
    async writeContent(tx, data, raw = {}) {
      if (blocked(raw)) return false
      const opts = optionsOf(raw), etag = etagOf(raw.etag), target = identityOf(data, 'vorId')
      const multiplier = raw.intervalMultiplier ?? 1
      if (![1,3].includes(multiplier)) throw fault('invalid')
      let encoded
      try { encoded = await encodeEstimatContent(data, max) } catch (err) {
        if (blocked(raw)) return false
        throw err
      }
      if (blocked(raw)) return false
      const r = await tx.query(UPSERT, successParams(target, data, opts, etag, encoded, dueAt(opts, multiplier)))
      if (r.rowCount > 0) return true
      const existing = (await tx.query(`select project_id as "projectId",estimate_id as "estimateId"
        from osp_private.estimat_live_sources where source_vor_id=$1`, [target.sourceVorId])).rows[0]
      if (!existing || existing.projectId !== target.projectId || existing.estimateId !== target.estimateId) throw fault('source_mismatch')
      return false
    },
    async saveContent(target, data, raw = {}) {
      if (blocked(raw)) return false
      const ids = identityOf(target), opts = optionsOf(raw), etag = etagOf(raw.etag)
      if (!sameIdentity(ids, identityOf(data, 'vorId'))) throw fault('source_mismatch')
      let encoded
      try { encoded = await encodeEstimatContent(data, max) } catch (err) {
        if (blocked(raw)) return false
        throw err
      }
      if (blocked(raw)) return false
      return db.write(null, async tx => {
        if (blocked(raw)) return false
        const current = await lockCurrent(tx, ids, opts)
        if (!current || blocked(raw)) return false
        return (await tx.query(SAVE, [...successParams(ids, data, opts, etag, encoded, baseAt(opts)), opts.intervalSec])).rowCount > 0
      })
    },
    async markNotModified(target, raw = {}) {
      if (blocked(raw)) return false
      const ids = identityOf(target), opts = optionsOf(raw)
      const etag = etagOf(raw.etag, 'cache_corrupt'), asked = etagOf(target.etag, 'cache_corrupt')
      return db.write(null, async tx => {
        if (blocked(raw)) return false
        const current = await lockCurrent(tx, ids, opts, true)
        if (!current || blocked(raw)) return false
        // ETag запроса должен совпадать с тем снимком, который сейчас хранится.
        if (!asked || !target.hasPayload || !current.hasPayload || current.forceFull) throw fault('cache_corrupt')
        const stored = etagOf(current.etag, 'cache_corrupt')
        if (!stored || !weakMatch(asked, stored)) return false
        if (etag !== null && !weakMatch(etag, asked)) throw fault('cache_corrupt')
        if (current.payloadLength > maxPayload) throw fault('too_large')
        // 304 экономит сеть, но не делает повреждённый снимок актуальным. Под общим семафором
        // проверяем его, включая полную тройку и метаданные, до обновления ok_at.
        let data
        try { data = await decodeEstimatContent(current.payload, current.payloadSha256, max) } catch (err) {
          if (blocked(raw)) return false
          throw err
        }
        if (blocked(raw)) return false
        checkSnapshot(data, ids, current, current.priceToken)
        return (await tx.query(NOT_MODIFIED, [...current.args, etag ?? current.etag, baseAt(opts), opts.intervalSec])).rowCount > 0
      })
    },
    async markFailure(target, raw = {}) {
      if (blocked(raw)) return false
      const ids = identityOf(target), opts = optionsOf(raw)
      if (!FAILURE_STATUS.has(raw.status)) throw fault('invalid')
      const errorCode = FAILURE_CODES.has(raw.errorCode) ? raw.errorCode : 'error'
      const retry = raw.retryAfterMs ?? 0
      if (!Number.isSafeInteger(retry) || retry < 0) throw fault('invalid')
      return db.write(null, async tx => {
        if (blocked(raw)) return false
        const current = await lockCurrent(tx, ids, opts)
        if (!current || blocked(raw)) return false
        const base = Math.max(at().getTime(), opts.checkedAt.getTime())
        const count = Math.min(current.failCount + 1, 2147483647)
        const backoff = Math.min(1800, 60 * 2 ** Math.min(count - 1, 5)) * 1000
        const previousRetry = current.retryAfterUntil ? timestamp(current.retryAfterUntil).getTime() : 0
        const retryUntil = Math.max(previousRetry > base ? previousRetry : 0, retry ? base + retry : 0)
        const next = timestamp(Math.max(base + backoff, retryUntil))
        return (await tx.query(FAILURE, [...current.args, raw.status, errorCode, count, next,
          retryUntil ? timestamp(retryUntil) : null, FORCE_FULL_CODES.has(errorCode)])).rowCount > 0
      })
    },
    async readTender(who, tenderId) {
      return db.read(who, async tx => (await tx.query('select osp_private.estimat_live_read_tender($1) as meta', [uuidOf(tenderId)])).rows[0].meta)
    },
    async readLink(who, linkId, { baseline = 'ack', signal, canRecover = () => true } = {}) {
      if (baseline !== 'ack' && baseline !== 'release') throw fault('invalid')
      const id = uuidOf(linkId)
      const checkRead = () => { if (signal?.aborted) throw fault('aborted') }
      checkRead()
      // Один SQL snapshot: права нельзя проверять отдельным запросом относительно
      // связи, охвата или снимка. Булев признак остаётся внутри сервера до проекции detail.
      const row = await db.read(who, async tx => {
        checkRead()
        return (await tx.query(`select r.*, osp_private.estimat_price_view_allowed($1) as can_view_prices
        from osp_private.estimat_live_read_link($1,$2,$3) r`,
        [id, baseline, maxPayload])).rows[0]
      })
      checkRead()
      if (!row?.meta) throw fault('cache_corrupt')
      let data = null
      try {
        if (row.payload_length > maxPayload) throw fault('too_large')
        if (row.payload != null) {
          data = await decodeEstimatContent(row.payload, row.payload_sha256, max)
          checkRead()
          const { link } = row.meta, source = link?.source
          if (!link?.current) throw fault('cache_corrupt')
          checkSnapshot(data, identityOf(link), source, row.payload_price_token)
        } else if (row.meta.link?.source?.hasPayload) throw fault('cache_corrupt')
      } catch (err) {
        // Авторизованный снимок мог устареть за время распаковки. Не переключаем mark на
        // internal: функция повторит право и scope под тем же who и проверит CAS.
        // Если барьер не передали, по умолчанию не пишем; ошибка записи не подменяет
        // безопасную ошибку чтения и не раскрывает тело/текст драйвера.
        if (err instanceof EstimatLiveStoreError && ['cache_corrupt','too_large'].includes(err.code)
            && row.meta.link?.current && row.meta.link.source?.hasPayload) {
          try {
            if (!blocked({ signal }) && canRecover()) await db.write(who, async tx => {
              if (!blocked({ signal }) && canRecover()) await tx.query('select osp_private.estimat_live_flag_corrupt($1,$2,$3,$4,$5)',
                [id, row.payload_sha256, row.meta.link.source.okAt, at(), err.code])
            })
          } catch { /* следующая проверка опросом повторит обнаружение */ }
        }
        throw err
      }
      return { ...row.meta, data, canViewPrices: data !== null && row.can_view_prices === true }
    },
    async refreshTender(who, tenderId, raw = {}) {
      const id = uuidOf(tenderId)
      const guard = () => {
        if (blocked(raw) || (raw.canStart && !raw.canStart())) throw fault('blocked')
      }
      guard()
      return db.write(who, async tx => {
        // Барьер/остановка могли возникнуть в ожидании соединения.
        guard()
        return (await tx.query('select osp_private.estimat_live_refresh_tender($1,$2) as count', [id, at()])).rows[0].count
      })
    },
  }
}
