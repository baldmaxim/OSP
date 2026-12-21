// Обнаружение живых ВОР EstiMat (контракт v1 ред. 4, этап Э4б).
// Только наличие схемы/проверка подключения; ни обхода сметы, ни опроса содержимого ВОР.
import { checkCapabilities, ESTIMAT_VOR_BOOK_OPERATIONS, ESTIMAT_VOR_CONTENT_OPERATIONS } from './estimatApi.js'
import { EstimatError } from './estimatClient.js'
import { dbDeadlineError } from './db.js'

export const ESTIMAT_LIVE_SCOPES = Object.freeze(['estimates:read', 'vor:read'])
export const ESTIMAT_LIVE_ROLE = 'engineer' // Инженер-сметчик; rp в EstiMat — УОК-офис.
export const ESTIMAT_CAPABILITY_DEFAULTS = Object.freeze({ intervalMs: 300_000, retryMs: 30_000 })
export const ESTIMAT_NO_SCHEMA_CODES = Object.freeze(['42P01', '42883', '3F000', '42703'])
const noSchema = (err) => ESTIMAT_NO_SCHEMA_CODES.includes(err?.code) || ESTIMAT_NO_SCHEMA_CODES.includes(err?.cause?.code)
const silent = { warn() {} }

// Проверка не читает данные/цены и не зависит от прежнего estimat_meta. Э4а —
// административная привязка, Э5b — отдельная готовность живого чтения.
export const ESTIMAT_SCHEMA_QUERY = `
  select
    not exists (select 1 from unnest($1::text[]) as names(name) where to_regclass(name) is null)
    and not exists (select 1 from unnest($2::text[]) as names(name) where to_regprocedure(name) is null)
    and exists (select 1 from pg_catalog.pg_attribute
      where attrelid = to_regclass('osp_private.estimat_bindings')
        and attname = 'live_enabled' and atttypid = 'boolean'::regtype and not attisdropped)
    as ready,
    not exists (select 1 from unnest($3::text[]) as names(name) where to_regclass(name) is null)
    and not exists (select 1 from unnest($4::text[]) as names(name) where to_regprocedure(name) is null)
    and exists (select 1 from pg_catalog.pg_attribute
      where attrelid = to_regclass('osp_private.estimat_live_sources')
        and attname = 'force_full' and atttypid = 'boolean'::regtype and not attisdropped)
    as "liveReady",
    to_regclass('osp_auth.identity_links') is not null
    and to_regclass('osp_private.api_keys') is not null
    and not exists (select 1 from unnest($5::text[]) as names(name) where to_regprocedure(name) is null)
    as "inboundReady",
    to_regclass('osp_private.estimat_release_requests') is not null
    and to_regclass('osp_private.estimat_release_orphans') is not null
    and not exists (select 1 from unnest($6::text[]) as names(name) where to_regprocedure(name) is null)
    and (select count(*) from pg_catalog.pg_attribute where attrelid=to_regclass('osp_private.estimat_vor_releases')
      and not attisdropped and ((attname='publication_checked' and atttypid='boolean'::regtype)
        or (attname='publication_error' and atttypid='text'::regtype)))=2
    as "releaseReady",
    to_regprocedure('osp_private.estimat_notifications(uuid,integer,timestamp with time zone)') is not null
    as "notificationsReady",
    to_regclass('osp_private.estimat_vor_publications') is not null
    and to_regclass('osp_private.estimat_publication_objects') is not null
    and to_regclass('osp_private.estimat_slot_current_document') is not null
    and not exists (select 1 from unnest($7::text[]) as names(name) where to_regprocedure(name) is null)
    as "publicationReady",
    to_regprocedure('osp_private.estimat_supply_mapping(uuid)') is not null
    as "mappingReady"`
const tables = Object.freeze([
  'estimat_bindings', 'tender_vor_slots', 'estimat_vor_links', 'estimat_live_sources',
  'estimat_vor_bases', 'estimat_vor_releases', 'estimat_kp_basis', 'integration_requests',
].map((n) => `osp_private.${n}`))
const liveTables = Object.freeze(['estimat_live_current_links', 'estimat_live_link_meta'].map((n) => `osp_private.${n}`))
const liveFunctions = Object.freeze([
  'estimat_live_read_tender(uuid)', 'estimat_live_read_link(uuid,text,integer)',
  'estimat_live_refresh_tender(uuid,timestamp with time zone)',
  'estimat_live_flag_corrupt(uuid,text,timestamp with time zone,timestamp with time zone,text)',
  'estimat_price_view_allowed(uuid)',
].map((n) => `osp_private.${n}`))
const inboundFunctions = Object.freeze([
  'estimat_inbound_require(text)', 'estimat_inbound_manual_vors(uuid)',
  'estimat_inbound_list(uuid,text,timestamp with time zone,uuid,uuid)',
  'estimat_inbound_preflight(uuid,uuid,uuid,uuid,uuid,text,boolean)',
  'estimat_inbound_replay_allowed(uuid,uuid)',
  'estimat_inbound_replay_authorize(uuid,uuid,uuid,uuid,timestamp with time zone)',
  'estimat_inbound_unlink_context(uuid)',
].map(n => `osp_private.${n}`))
const releaseFunctions = Object.freeze([
  'estimat_release_download(uuid)', 'estimat_release_replay(uuid,text,timestamp with time zone)',
  'estimat_inbound_replay_allowed(uuid,uuid)',
].map(n => `osp_private.${n}`))
const publicationFunctions = Object.freeze([
  'estimat_publication_lock(uuid,text,text)', 'estimat_load_release(uuid,text,text,uuid)',
  'estimat_current_publication_meta(uuid,uuid[])', 'estimat_lock_estimate_scope(uuid)',
  'tender_estimate_replace_impl(uuid,text,jsonb,uuid,text,uuid,uuid)',
].map(n => `osp_private.${n}`))
const functions = Object.freeze([
  'estimat_admin_state()', 'estimat_binding_set(uuid,uuid,text,text)', 'estimat_binding_delete(uuid)',
  'estimat_binding_live_set(uuid,boolean)', 'estimat_user_flags()', 'estimat_require(text)', 'estimat_object_ok(uuid,text)',
  'estimat_tender_require(uuid,text,uuid)', 'estimat_link_require(uuid,text)',
].map((n) => `osp_private.${n}`))

// Метаданные спецификации — только известная форма, не произвольный текст внешнего ответа.
const versionOf = (v) => typeof v === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v) ? v : null
const shaOf = (v) => typeof v === 'string' && v.length === 64 && /^[0-9a-f]{64}$/.test(v) ? v : null
const roleOf = (v) => typeof v === 'string' && /^[a-z_]{1,30}$/.test(v) ? v : null
const failReason = (err) => ({ auth: 'unauthorized', scope: 'missing_scope', not_configured: 'not_configured' }[err?.code] || 'estimat_unavailable')

export function createEstimatCapability({ db = null, api = null, config = {}, log = silent, now = Date.now, options = {}, canDiscover = () => true } = {}) {
  const o = { ...ESTIMAT_CAPABILITY_DEFAULTS, ...options }
  const configInvalid = Boolean(config.configErrors?.length)
  let schemaReady = false
  let liveSchemaReady = false
  let inboundSchemaReady = false
  let releaseSchemaReady = false, notificationsSchemaReady = false
  let publicationSchemaReady = false, mappingSchemaReady = false, mappingSchemaKnown = false
  let schemaReason = db ? 'no_schema' : 'no_db'
  let key = { ok: false, reason: configInvalid ? 'config_invalid' : api?.configured ? 'not_checked' : 'not_configured' }
  let specState = 'unknown'
  let cachedSpec = null
  let schemaChecking = null
  let schemaEpoch = 0, schemaSerial = 0, appliedSchemaSerial = 0
  let externalChecking = null
  let externalAdminRequested = false
  // Последнее удачно прочитанное состояние живой схемы: сбой БД его не меняет.
  let liveConfirmed = false
  let timer = null
  let timerArmed = false
  let timerDue = 0
  let generation = 0 // не восстановить готовность устаревшим ответом после отказа ключа/отката схемы
  const controller = new AbortController()
  const signal = controller.signal
  const time = () => new Date(now()).toISOString()
  const resetKey = (reason, checked = true) => { key = { ok: false, reason, checkedAt: checked ? time() : null }; specState = 'unknown' }
  const invalidate = (reason, checked = true) => { generation++; cachedSpec = null; resetKey(reason, checked) }
  const discoveryAllowed = () => {
    if (externalAdminRequested) return true
    try { return Boolean(canDiscover()) } catch { return false }
  }
  const ensureDiscovery = attempt => {
    // Автоматическая проверка не проходит барьер даже при долгом ожидании
    // rate limiter. Явную команду администратора проверяет защищённый маршрут.
    if (signal.aborted) throw new EstimatError('aborted', 'Проверка EstiMat отменена')
    // Отказ/откат между постановкой в очередь и реальным HTTP отменяет старую
    // попытку. Админ может явно проверять ключ при наличии только схемы Э4а.
    if (attempt !== generation || !schemaReady || (!externalAdminRequested && !liveSchemaReady) || !discoveryAllowed()) {
      throw new EstimatError('discovery_paused', 'Проверка EstiMat приостановлена')
    }
  }

  function checkSchema(dbOptions) {
    if (!db || signal.aborted) return Promise.resolve(false)
    const check = async () => {
      const wasLiveReady = liveConfirmed
      const epoch = schemaEpoch, serial = ++schemaSerial
      const current = () => epoch === schemaEpoch && serial >= appliedSchemaSerial && !signal.aborted
      try {
        const row = await db.read(null, async (tx) => (await tx.query(ESTIMAT_SCHEMA_QUERY, [tables, functions, liveTables, liveFunctions, inboundFunctions, releaseFunctions, publicationFunctions])).rows[0], dbOptions)
        if (!current()) return schemaReady
        appliedSchemaSerial = serial
        schemaReady = row?.ready === true
        liveSchemaReady = schemaReady && row?.liveReady === true
        inboundSchemaReady = liveSchemaReady && row?.inboundReady === true
        releaseSchemaReady = liveSchemaReady && row?.releaseReady === true
        notificationsSchemaReady = liveSchemaReady && row?.notificationsReady === true
        publicationSchemaReady = releaseSchemaReady && row?.publicationReady === true
        // Сопоставление обычных файлов снабжения не зависит от live/API,
        // а его helper намеренно сохраняется при обратной миграции Э8.
        mappingSchemaKnown = typeof row?.mappingReady === 'boolean'
        mappingSchemaReady = row?.mappingReady === true
        schemaReason = schemaReady ? null : 'no_schema'
        liveConfirmed = liveSchemaReady
      } catch (err) {
        // Срок отдельного входящего запроса не доказывает исчезновение схемы.
        if (dbDeadlineError(err)) throw err
        if (!current()) return schemaReady
        appliedSchemaSerial = serial
        schemaReady = false
        liveSchemaReady = false
        inboundSchemaReady = false
        releaseSchemaReady = false; notificationsSchemaReady = false
        publicationSchemaReady = false; mappingSchemaReady = false; mappingSchemaKnown = false
        schemaReason = noSchema(err) ? 'no_schema' : 'db_error'
        log.warn({ reason: schemaReason }, 'estimat: не удалось подтвердить схему живых ВОР')
        if (schemaReason === 'db_error') {
          // Сбой БД не опровергает ни схему, ни ключ: готовность вернётся с первой удачной
          // проверкой (запрос или такт), а такт назначается не позже retryMs.
          retrySoon()
          return false
        }
      }
      if (!schemaReady || (wasLiveReady && !liveSchemaReady)) {
        invalidate(configInvalid ? 'config_invalid' : api?.configured ? 'not_checked' : 'not_configured', false)
      }
      return schemaReady
    }
    // Входящий вызов имеет свой срок: не привязываем его к чужому долгому
    // фоновому запросу и не отменяем этот фон его AbortSignal.
    if (dbOptions) return check()
    schemaChecking ??= check().finally(() => { schemaChecking = null })
    return schemaChecking
  }

  async function checkKey(attempt) {
    // Уже подтверждённая возможность остаётся доступной, пока идёт очередная проверка.
    // Недействительный ключ или новая версия/отпечаток немедленно гасят прежнюю оценку.
    if (configInvalid || !api?.configured) {
      cachedSpec = null
      resetKey(configInvalid ? 'config_invalid' : 'not_configured')
      return false
    }
    try {
      ensureDiscovery(attempt)
      const caps = await api.capabilities({ signal, onRequest: () => ensureDiscovery(attempt) })
      if (attempt !== generation || signal.aborted) return false
      ensureDiscovery(attempt)
      const c = checkCapabilities(caps, ESTIMAT_LIVE_SCOPES)
      const expired = c.expiresAt != null && Date.parse(c.expiresAt) <= now()
      const role = roleOf(caps.role)
      const reason = !c.ok ? 'missing_scope' : c.narrowed ? 'key_narrowed' : expired ? 'key_expired'
        : role !== ESTIMAT_LIVE_ROLE ? 'wrong_role' : null
      const apiVersion = versionOf(caps.apiVersion)
      const contractSha256 = shaOf(caps.contractSha256)
      if (reason || !cachedSpec || cachedSpec.apiVersion !== apiVersion || cachedSpec.contractSha256 !== contractSha256) {
        cachedSpec = null
        specState = 'unknown'
      }
      key = { ok: !reason, reason, missing: c.missing, role, apiVersion,
        contractSha256, narrowed: c.narrowed, expiresAt: c.expiresAt, checkedAt: time() }
      return key.ok
    } catch (err) {
      if (attempt !== generation || signal.aborted) return false
      cachedSpec = null
      if (err?.code === 'discovery_paused') { resetKey('not_checked', false); return false }
      resetKey(failReason(err))
      log.warn({ reason: key.reason }, 'estimat: подключение не подтверждено')
      return false
    }
  }

  async function checkSpec(attempt) {
    // При смене отпечатка/версии перечитываем OpenAPI без If-None-Match. 304 допустим только
    // после 200 с ранее известными операциями и отпечатком действующего ключа.
    const same = cachedSpec && cachedSpec.apiVersion === key.apiVersion && cachedSpec.contractSha256 === key.contractSha256
    const etag = same ? cachedSpec.etag : null
    try {
      ensureDiscovery(attempt)
      const spec = await api.openapi({ etag, signal, onRequest: () => ensureDiscovery(attempt) })
      if (attempt !== generation || signal.aborted) return
      ensureDiscovery(attempt)
      const version = versionOf(spec.apiVersion)
      const sha = shaOf(spec.contractSha256)
      if (spec.notModified) {
        if (!etag || (sha && key.contractSha256 && sha !== key.contractSha256)) throw new Error('спецификация не подтверждена')
      } else {
        if (!Array.isArray(spec.operations) || (version && key.apiVersion && version !== key.apiVersion)
          || (sha && key.contractSha256 && sha !== key.contractSha256)) throw new Error('спецификация не подтверждена')
        const available = ESTIMAT_VOR_CONTENT_OPERATIONS.every((op) => spec.operations.includes(op))
        // Книга ВОР — отдельный признак той же проверенной спецификации: без неё живые ВОР работают, нет только выпуска.
        const book = ESTIMAT_VOR_BOOK_OPERATIONS.every((op) => spec.operations.includes(op))
        // В актуальной версии API действительная спецификация имеет и версию, и отпечаток;
        // неполный ответ не объявляет новую возможность готовой.
        if (available && (!key.apiVersion || !key.contractSha256 || !version || !sha)) throw new Error('спецификация не подтверждена')
        cachedSpec = { etag: spec.etag || null, apiVersion: key.apiVersion, contractSha256: key.contractSha256, available, book }
      }
      specState = cachedSpec.available ? 'available' : 'not_in_api'
    } catch (err) {
      if (attempt !== generation || signal.aborted) return
      cachedSpec = null
      specState = 'unknown'
      if (err?.code === 'discovery_paused') { resetKey('not_checked', false); return }
      if (err?.code === 'auth' || err?.code === 'scope') resetKey(failReason(err))
      log.warn({ reason: 'estimat_unavailable' }, 'estimat: спецификация не подтверждена')
    }
  }

  // Явная команда администратора может проверить подключение при выключенном live. Без неё
  // фон при live=off не вызывает даже capabilities/OpenAPI. Проверки соединения объединяются.
  function refresh({ external = config.live === true, admin = false, dbOptions } = {}) {
    if (!external) return checkSchema(dbOptions)
    if (signal.aborted) return Promise.resolve(false)
    if (admin) externalAdminRequested = true
    externalChecking ??= (async () => {
      if (!(await checkSchema()) || signal.aborted || (!externalAdminRequested && !liveSchemaReady)) return false
      if (!discoveryAllowed()) {
        if (key.ok || cachedSpec) invalidate('not_checked', false)
        return false
      }
      const attempt = generation
      if (await checkKey(attempt) && !signal.aborted) await checkSpec(attempt)
      return active()
    })().finally(() => { externalChecking = null; externalAdminRequested = false })
    return externalChecking
  }
  const keyReady = () => Boolean(!signal.aborted && key.ok && (key.expiresAt == null || Date.parse(key.expiresAt) > now()))
  const liveVor = () => !config.live ? 'off' : liveSchemaReady ? specState : 'unknown'
  const active = () => !signal.aborted && schemaReady && liveSchemaReady && !configInvalid && config.live === true && keyReady() && specState === 'available'
  // Формирование выпуска из книги EstiMat: живые ВОР готовы и подтверждённая спецификация содержит getVorBook.
  const bookAvailable = () => active() && cachedSpec?.book === true
  // Для сводки: available | not_in_api (спецификация подтверждена, книги в ней нет) | unknown (не проверено или недоступно).
  const releaseBook = () => bookAvailable() ? 'available'
    : cachedSpec && specState !== 'unknown' && cachedSpec.book === false ? 'not_in_api' : 'unknown'
  const reason = () => {
    if (!schemaReady) return schemaReason
    if (!liveSchemaReady) return 'no_schema'
    if (configInvalid) return 'config_invalid'
    if (!config.live) return 'off'
    if (!keyReady()) return key.ok ? 'key_expired' : key.reason
    if (specState === 'not_in_api') return 'not_in_api'
    return active() ? null : 'estimat_unavailable'
  }

  function schedule(ms) {
    if (signal.aborted || !db || !config.live || configInvalid) return
    timerArmed = true
    timerDue = now() + ms
    timer = setTimeout(async () => {
      timerArmed = false
      try { await refresh() } finally { schedule(active() || specState === 'not_in_api' ? o.intervalMs : o.retryMs) }
    }, ms)
    timer.unref?.()
  }
  // Идущий такт сам назначит повтор через retryMs; переносим только ожидающий таймер.
  function retrySoon() {
    if (!timerArmed || timerDue - now() <= o.retryMs) return
    clearTimeout(timer)
    schedule(o.retryMs)
  }
  return {
    abortSignal: signal,
    schemaReady: () => schemaReady,
    liveSchemaReady: () => liveSchemaReady,
    inboundSchemaReady: () => inboundSchemaReady,
    releaseSchemaReady: () => releaseSchemaReady,
    notificationsSchemaReady: () => notificationsSchemaReady,
    publicationSchemaReady: () => publicationSchemaReady,
    mappingSchemaReady: () => mappingSchemaReady,
    mappingSchemaKnown: () => mappingSchemaKnown,
    schemaReason: () => schemaReason,
    active,
    bookAvailable,
    releaseBook,
    reason,
    liveVor,
    keyReady,
    keyReason: () => keyReady() ? null : key.ok ? 'key_expired' : key.reason,
    info: () => ({
      configured: Boolean(api?.configured), keyReady: keyReady(), reason: keyReady() ? null : key.ok ? 'key_expired' : key.reason,
      apiVersion: key.apiVersion ?? null, contractSha256: key.contractSha256 ?? null, role: key.role ?? null,
      narrowed: Boolean(key.narrowed), expiresAt: key.expiresAt ?? null, missing: key.missing || [], checkedAt: key.checkedAt ?? null,
    }),
    refresh,
    // У Э5 отказ авторизации при чтении источника сразу снимает готовность до следующей проверки.
    keyFailed: (err) => invalidate(failReason(err)),
    // Между проверкой наличия схемы и функцией администратора мог состояться откат миграции.
    schemaFailed() { schemaEpoch++; schemaReady = false; liveSchemaReady = false; inboundSchemaReady = false; releaseSchemaReady = false; notificationsSchemaReady = false; publicationSchemaReady = false; mappingSchemaReady = false; mappingSchemaKnown = false; schemaReason = 'no_schema'; invalidate('not_checked', false) },
    liveSchemaFailed() { schemaEpoch++; liveSchemaReady = false; inboundSchemaReady = false; releaseSchemaReady = false; notificationsSchemaReady = false; publicationSchemaReady = false; invalidate('not_checked', false) },
    inboundSchemaFailed() { schemaEpoch++; inboundSchemaReady = false },
    releaseSchemaFailed() { schemaEpoch++; releaseSchemaReady = false; publicationSchemaReady = false },
    notificationsSchemaFailed() { schemaEpoch++; notificationsSchemaReady = false },
    publicationSchemaFailed() { schemaEpoch++; publicationSchemaReady = false },
    mappingSchemaFailed() { schemaEpoch++; mappingSchemaReady = false; mappingSchemaKnown = false },
    start() { if (!timer) schedule(0) },
    async stop() {
      controller.abort()
      clearTimeout(timer)
      timer = null
      await Promise.allSettled([schemaChecking, externalChecking])
    },
  }
}
