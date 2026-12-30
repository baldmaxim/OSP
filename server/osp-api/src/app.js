// osp-api — свой API портала ОСП (этап 3, migration/PLAN.md). Сейчас — маршруты вместо Edge
// Functions Supabase: /api/fn/s3-presign, /api/fn/ai-assist, /api/rates/*. Данные пока берутся из
// Supabase (под токеном пользователя, RLS действует как в браузере); на этапе переноса базы меняется
// только источник, маршруты остаются.
//
// Данные. Задан OSP_PGRST_URL — работает шлюз /api/db (src/routes/dbGateway.js): портал читает и пишет
// базу Яндекса через PostgREST на этом сервере, маршруты файлов, ИИ и расценок берут данные там же.
// Не задан — шлюза нет, данные в Supabase.
//
// Кто вошёл. Задан SUPABASE_JWT_SECRET — токен проверяется здесь (src/lib/token.js); задан OSP_DB_URL —
// статус учётки читается из базы с коротким кэшем (src/lib/userStatus.js). Не заданы — как раньше:
// оба шага запросами к Supabase. Вернуть прежний путь — убрать ключ из окружения и перезапустить.
//
// Свой вход (AUTH_MODE): supabase — как раньше; both — пилот своего входа (OSP_AUTH_PILOT_IDS); own — только
// свой вход: учётки и пароли в базе Яндекса, сессия в httpOnly-cookie, Supabase не нужен (src/lib/auth/,
// src/lib/principal.js, src/routes/auth.js); keycloak — единый вход СУ-10 (OIDC, src/lib/auth/oidc.js): пароли ведёт
// Keycloak, учётки, роли и права — по-прежнему база портала. Переключение и откат — одной строкой окружения и перезапуском.
//
// Замок сайта (OSP_WEB_GATE=1, сервер corp): osp-api в общей сети сервера, поэтому без жетона X-OSP-Web от osp-web — 403;
// изнутри контейнера (loopback, без X-Forwarded-For) — пропуск. Проверка — первым хуком, до всего остального.
//
// Журнал: метод, ШАБЛОН маршрута, код, время. Ни адреса с параметрами (в ?key= ключ rates-api), ни
// заголовков, ни тел запросов (в них текст договоров) в журнал не попадает. Ответы не кешируются.
import fs from 'node:fs'
import Fastify, { LogController } from 'fastify'
import { createClient } from '@supabase/supabase-js'
import { PostgrestClient } from '@supabase/postgrest-js'
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'
import Anthropic from '@anthropic-ai/sdk'
import { configuredParts, checkOwnAuthConfig, isSessionMode, READY_PARTS, READY_OPTIONAL, parseSecurity } from './config.js'
import { bearerToken, safeEqual } from './lib/keys.js'
import { createDb, dbUnavailable, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT } from './lib/db.js'
import { createTokenVerifier } from './lib/token.js'
import { createUserStatus, STATUS_DEFAULTS } from './lib/userStatus.js'
import { createSectionRights } from './lib/sectionRights.js'
import { cleanupUploadIntents } from './lib/uploadIntents.js'
import { createRateLimit, createConcurrency, createByteBudget, createKeyedByteBudget, DEFAULT_LIMITS } from './lib/limits.js'
import { access, installAccess } from './lib/access.js'
import { OPEN_ROUTES } from './open-routes.js'
import { registerS3Presign } from './routes/s3Presign.js'
import { createServiceApi } from './lib/serviceApi.js'
import { createDcRequestsCreate } from './lib/dcRequestsCreate.js'
import { registerDcRequestsCreate } from './routes/dcRequestsCreate.js'
import { registerBidFiles } from './routes/bidFiles.js'
import { registerAiAssist } from './routes/aiAssist.js'
import { registerRates, parseRatesKeys } from './routes/rates.js'
import { registerDocReview } from './routes/docReview.js'
import { registerDocCheckMd } from './routes/docCheckMd.js'
import { registerContractNumbers } from './routes/contractNumbers.js'
import { createContractNumbers } from './lib/contractNumbers.js'
import { registerDocCheckAi } from './routes/docCheckAi.js'
import { registerCounterparties } from './routes/counterparties.js'
import { registerCounterpartiesImports } from './routes/counterpartiesImports.js'
import { registerCounterpartyFocus } from './routes/counterpartyFocus.js'
import { registerApiKeys } from './routes/apiKeys.js'
import { createApiKeyStore } from './lib/apiKeys.js'
import { registerCovers } from './routes/covers.js'
import { registerDbGateway, createInternalTokens, createRemoteVerifier, GATEWAY_URL } from './routes/dbGateway.js'
import { createAuthAdmin, createAuthUsersMirror } from './lib/authUsers.js'
import { createWriteBarrier } from './lib/writeBarrier.js'
import { createLoadStatus, isFinalLoad } from './lib/loadStatus.js'
import { createLarixClient } from './lib/larixClient.js'
import { createLarixSync, dbTarget, supabaseTarget } from './lib/larixSync.js'
import { createSupplyImport } from './lib/supplyImport.js'
import { createSignalClient } from './lib/signalClient.js'
import { createSignalApi } from './lib/signalApi.js'
import { createSignalWriteApi, SIGNAL_WRITE_ALLOW, SIGNAL_WRITE_SCOPES } from './lib/signalWriteApi.js'
import { createSignalUpload, createUploadStorage } from './lib/signalUpload.js'
import { createSignalSync } from './lib/signalSync.js'
import { createDocReviewHashes, createDocReviewHashTick } from './lib/docReviewHashes.js'
import { createFocusImport } from './lib/focusImportWorker.js'
import { createSignalJobs, createSignalCapability, createDisabledCapability } from './lib/signalJobs.js'
import { createEstimatRuntime } from './lib/estimatRuntime.js'
import { createEstimatLiveStore } from './lib/estimatLiveStore.js'
import { createEstimatLiveJobs } from './lib/estimatLiveJobs.js'
import { createEstimatIntegrationStore } from './lib/estimatIntegrationStore.js'
import { createEstimatReleaseStore, createEstimatReleaseStorage, EstimatReleaseError } from './lib/estimatReleaseStore.js'
import { createEstimatPublicationStore, createEstimatPublicationStorage, EstimatPublicationError } from './lib/estimatPublicationStore.js'
import { createRegistryRefresh } from './lib/registryRefresh.js'
import { createSecretBox } from './lib/auth/secretBox.js'
import { createPasswordVerifier } from './lib/auth/passwords.js'
import { loadBlocklist } from './lib/auth/policy.js'
import { createSessions, SESSION_DEFAULTS } from './lib/auth/sessions.js'
import { createAuthService } from './lib/auth/service.js'
import { createPrincipalResolver, csrfProblem, clearSessionCookies } from './lib/principal.js'
import { registerAuth } from './routes/auth.js'
import { createSignup } from './lib/auth/signup.js'
import { createProofOfWork } from './lib/auth/proofOfWork.js'
import { createMailOutbox, createSmtpTransport } from './lib/auth/mailOutbox.js'
import { registerSignup } from './routes/signup.js'
import { createBidPositions } from './lib/bidPositions.js'
import { parseUpstream, upstreamFetch } from './lib/upstreamFetch.js'
import { createOidc } from './lib/auth/oidc.js'
import { createRecheck } from './lib/auth/oidcRecheck.js'
import { createIdentity } from './lib/auth/identity.js'
import { createKcAdmin } from './lib/auth/kcAdmin.js'
import { createSsoCheckReadiness } from './lib/auth/ssoCheckReadiness.js'
import { createAccessSync } from './lib/auth/accessSync.js'
import { registerOidc, rewriteOidcUrl } from './routes/oidc.js'
import { registerIdentityAdmin } from './routes/identityAdmin.js'
import { createOrgs } from './lib/auth/orgs.js'
import { createOrgAdmin } from './lib/auth/orgAdmin.js'
import { registerOrgAdmin } from './routes/orgAdmin.js'
import { registerSignal } from './routes/signal.js'
import { registerEstimat } from './routes/estimat.js'
import { registerEstimatLive } from './routes/estimatLive.js'
import { registerEstimatIntegration } from './routes/estimatIntegration.js'
import { registerEstimatRelease } from './routes/estimatRelease.js'
import { registerEstimatPublication } from './routes/estimatPublication.js'

// Список разрешённого шлюзу данных — выдача прав прода как есть (scripts/build-db-allow.mjs).
const ALLOW = JSON.parse(fs.readFileSync(new URL('./data/allow.json', import.meta.url), 'utf8'))
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Функции портала, которые меняют учётку во входе Supabase Auth, а не только строки базы.
const AUTH_ADMIN_RPC = { admin_delete_user: 'deleteUser', admin_confirm_user_email: 'confirmEmail' }
const AUTH_CLEANUP_MS = 10 * 60_000
const SUPERADMIN_TTL_MS = 30_000
// Чтение шлюза дольше этого — в журнал службы (быстрые удачные чтения пишет только nginx).
const SLOW_READ_MS = 1000
// Ключи API: занести ключи из настроек сервера (пока не вышло) и убрать журнал вызовов старше 90 дней.
const API_KEYS_TICK_MS = 10 * 60_000
const DAY_MS = 24 * 60 * 60 * 1000

// Ответ ИИ ждём меньше, чем nginx ждёт нас (proxy_read_timeout 180 с, deploy/nginx/osp.root.sx.conf).
export const AI_TIMEOUT_MS = 170_000
// Тело запроса — как client_max_body_size в nginx.
export const BODY_LIMIT = 2 * 1024 * 1024
const READY_TIMEOUT_MS = 5_000
// Служебный объект проверки готовности S3: пишется и сразу удаляется (нужны ровно те права, что у
// загрузки и удаления файлов; HeadBucket требует ListBucket, которого у ключа может не быть).
export const READY_S3_KEY = 'osp-api/ready-check'

// Сроки клиента хранилища (19.11.2026: загрузка в «Должную осмотрительность» «зависала» — на первом файле, потом на 4-м). Клиент
// один на всю службу и держит соединения с хранилищем открытыми (keep-alive); таймаутов у него не было, и запрос по соединению,
// которое оборвалось по дороге без уведомления (сеть, NAT), ждал ответа без конца — подтверждение загрузки (HeadObject) висело,
// пока nginx не отвечал 504 через 3 минуты. Теперь: установка соединения — до 5 с, тишина в сокете — до 20 с (это срок простоя
// до получения заголовков ответа, не всего запроса: идущее скачивание не обрывается); по таймауту SDK сам повторяет запрос
// (TimeoutError — переходная ошибка) уже на новом соединении. Тело ответа после заголовков этими сроками НЕ защищено (@smithy/
// node-http-handler снимает их при получении заголовков): молчащее тело ждало бы вечно, поэтому код, который читает тело сам
// (src/lib/docReviewHashes.js), ставит свой сторож простоя. s3.connectTimeoutMs / s3.requestTimeoutMs — только для тестов.
export const S3_CONNECT_TIMEOUT_MS = 5_000
export const S3_REQUEST_TIMEOUT_MS = 20_000

export const defaultDeps = {
  createSupabase: (url, key, options) => createClient(url, key, options),
  createS3: (s3) => new S3Client({
    endpoint: s3.endpoint,
    region: s3.region,
    credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey },
    forcePathStyle: true, // cloud.ru — path-style адреса
    requestHandler: {
      connectionTimeout: s3.connectTimeoutMs ?? S3_CONNECT_TIMEOUT_MS,
      requestTimeout: s3.requestTimeoutMs ?? S3_REQUEST_TIMEOUT_MS,
    },
  }),
  createAnthropic: (apiKey) => new Anthropic({ apiKey, timeout: AI_TIMEOUT_MS }),
  createDb: (options) => createDb(options),
  // Проверки готовности — каждая бросает при отказе.
  checkSupabase: async (config, signal) => {
    const res = await fetch(`${config.supabaseUrl}/auth/v1/health`, { headers: { apikey: config.supabaseAnonKey }, signal })
    if (!res.ok) throw new Error(`auth health ${res.status}`)
  },
  checkS3: async (s3, bucket) => {
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: READY_S3_KEY, Body: 'ok', ContentType: 'text/plain' }))
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: READY_S3_KEY }))
  },
  checkAnthropic: async (client) => {
    await client.models.list({ limit: 1 }) // без токенов, бесплатно
  },
}

const SERVER_AUTH = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
// Вызов функции загрузки Larix в Supabase ждём не дольше минуты: у клиента supabase-js своего предела нет.
const LARIX_SUPABASE_TIMEOUT_MS = 60_000

// Базы, в которые пишет загрузка Larix (LARIX_SYNC_TARGETS), — для службы и для src/larix-cli.js.
export function buildLarixTargets(config, { db, deps = defaultDeps }) {
  const targets = []
  if (config.larix.targets.includes('db')) {
    if (!db) throw new Error('LARIX_SYNC_TARGETS=db: нет подключения к своей базе (OSP_DB_URL)')
    targets.push(dbTarget(db))
  }
  if (config.larix.targets.includes('supabase')) {
    const client = deps.createSupabase(config.supabaseUrl, config.supabaseServiceKey, {
      auth: SERVER_AUTH,
      global: {
        fetch: (input, init = {}) => {
          const timeout = AbortSignal.timeout(LARIX_SUPABASE_TIMEOUT_MS)
          return fetch(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout })
        },
      },
    })
    targets.push(supabaseTarget(client))
  }
  return targets
}

export const larixSecrets = (config) => [config.larix.password, config.larix.username, config.supabaseServiceKey]
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
// В журнал не попадают: заголовки входа, cookie, жетон сайта, ключ API (X-API-Key: расценки, выгрузка заявок) и любые токены
// (ответы Keycloak и Admin API в журнал не пишутся, это страховка на случай ошибки в коде).
export const LOG_REDACT = ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-osp-csrf"]', 'req.headers["x-osp-web"]',
  'req.headers["x-osp-activity"]', 'req.headers["x-api-key"]', 'res.headers["set-cookie"]', '*.access_token', '*.refresh_token', '*.id_token',
  '*.code_verifier', '*.client_secret', '*.password', '*.authorization', '*.cookie', '*["x-api-key"]']
function withLogSafety(logger) {
  if (!logger || typeof logger !== 'object' || typeof logger.child === 'function') return logger
  return {
    ...logger,
    redact: { paths: LOG_REDACT, censor: '[скрыто]' },
    // Адрес — только путь: строка запроса (в /api/rates бывает ?key=, у возврата из СУ-10 её снимает rewriteUrl) не пишется.
    serializers: { req: (req) => ({ method: req.method, url: String(req.url || '').split('?', 1)[0] }), ...logger.serializers },
  }
}

// Тело — объект JSON (как ждали Edge Functions); у запросов без тела (GET /api/auth/me) не проверяется.
function bodyIsObject(request) {
  if (request.method === 'GET' || request.method === 'HEAD') return true
  const body = request.body
  return Boolean(body) && typeof body === 'object' && !Array.isArray(body)
}

// Путь запроса (без строки параметров) содержит сегмент «.» или «..» — в том числе закодированный (%2e) — или «//».
export function hasDotSegments(rawUrl) {
  const path = String(rawUrl || '').split('?', 1)[0]
  if (path.includes('//')) return true
  for (const segment of path.split('/')) {
    let s = segment
    try { s = decodeURIComponent(segment) } catch { /* битая кодировка — сравниваем как есть */ }
    if (s === '.' || s === '..' || s.includes('/') || s.includes('\\')) return true
  }
  return false
}

function withTimeout(promise, ms) {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timeout ${ms} ms`)), ms) }),
  ]).finally(() => clearTimeout(timer))
}

export function buildApp({ config, deps = defaultDeps, logger = { level: 'info' }, limits = DEFAULT_LIMITS } = {}) {
  // Свой вход с неполными настройками не запускается (ключи, адрес портала, база, шлюз).
  checkOwnAuthConfig(config)
  // Настройки безопасности доступа: в тестах конфиг собирается руками — тогда значения по умолчанию.
  const security = config.security || parseSecurity({})
  const app = Fastify({
    logger: withLogSafety(logger),
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: BODY_LIMIT,
    // Адрес клиента (лимиты входа) — из X-Forwarded-For только от непосредственного соседа: до osp-api не
    // достаёт никто, кроме своего прокси, а он перезаписывает заголовок одним адресом клиента (config.js). На corp сосед с
    // чужим X-Forwarded-For не пройдёт замок сайта (ниже).
    trustProxy: config.trustProxy === 'peer' ? (address, hop) => hop === 0 : false,
    // Возврат из СУ-10: code и state — до маршрута в закрытое поле запроса (src/routes/oidc.js).
    rewriteUrl: rewriteOidcUrl,
  })

  // Замок сайта — первым: без жетона osp-web запрос не доходит ни до проверок, ни до базы.
  if (config.webGate?.enabled) {
    const webToken = config.webGate.token
    app.addHook('onRequest', async (request, reply) => {
      const header = request.headers['x-osp-web']
      if (typeof header === 'string' && safeEqual(header, webToken)) return
      if (!request.headers['x-forwarded-for'] && LOOPBACK.has(request.socket.remoteAddress)) return
      return reply.code(403).send({ error: 'Доступ только через сайт портала', code: 'OSP_WEB_GATE' })
    })
  }

  // Адрес с «.» / «..» (и закодированными %2e) или «//»: nginx раскрывает такой путь и выбирает location по нему, а сюда
  // передаёт исходный — запрос шёл бы по одному адресу с лимитами другого (/api/rates/kp/../../db/x — мимо лимита /api/).
  // Порталу такие адреса не нужны: 404, как любой неизвестный адрес (тело понятно и шлюзу, и прочим маршрутам).
  app.addHook('onRequest', async (request, reply) => {
    if (hasDotSegments(request.raw.url)) {
      const text = 'Недопустимый адрес запроса'
      return reply.code(404).send({ error: text, code: 'OSP_BAD_PATH', message: text, details: null, hint: null })
    }
  })

  // Своё подключение к базе — если задано. Неверная настройка (нет сертификата, не та строка)
  // останавливает запуск; доступность базы проверяет /api/ready.
  const db = config.db?.url
    ? deps.createDb({ url: config.db.url, caFile: config.db.caFile, max: config.db.poolMax, secondLockRole: config.db.secondLockRole || '', logger: app.log })
    : null
  if (db) app.addHook('onClose', async () => { await db.close() })
  const userStatus = db ? createUserStatus({ db, ttlMs: config.userStatusTtlMs ?? STATUS_DEFAULTS.ttlMs }) : null
  // Права разделов для шлюза данных и файлов (src/lib/sectionRights.js): тот же короткий кэш, что у статуса учётки.
  const sectionRights = deps.sectionRights || (db ? createSectionRights({ db, ttlMs: config.userStatusTtlMs ?? STATUS_DEFAULTS.ttlMs }) : null)
  const verifier = config.supabaseJwtSecret
    ? createTokenVerifier({ secret: config.supabaseJwtSecret, supabaseUrl: config.supabaseUrl })
    : null

  // Чей это токен входа → { id, email } либо null. Проверка на сервере, если задан секрет подписи;
  // иначе — запросом к Supabase с памятью на минуту (шлюз данных зовёт это на каждый запрос).
  const remoteVerify = createRemoteVerifier({ getUser: async (token) => {
    const client = deps.createSupabase(config.supabaseUrl, config.supabaseAnonKey, { auth: SERVER_AUTH })
    const { data, error } = await client.auth.getUser(token)
    return error ? null : data?.user || null
  } })
  const verifyUserToken = async (token) => {
    if (verifier) { try { return await verifier.verify(token) } catch { return null } }
    if (!config.supabaseUrl || !config.supabaseAnonKey) return null
    return remoteVerify(token)
  }

  // Шлюз данных: PostgREST на этом сервере. Клиент данных для маршрутов — тот же построитель запросов,
  // что у supabase-js, но к своему PostgREST и с внутренним токеном (кто, роль), выпускаемым на запрос.
  const gatewayOn = Boolean(config.dbGateway?.upstream)
  const mint = gatewayOn ? createInternalTokens({ secret: config.dbGateway.secret, dbRole: config.dbGateway.dbRole }) : null
  // Барьер записи на время переноса — один на шлюз и на маршрут файлов.
  const isReadOnly = createWriteBarrier({ file: config.dbGateway?.readOnlyFile, enabled: gatewayOn })
  // Какая копия данных за шлюзом: репетиция переноса или рабочая. У репетиции хранилище файлов и вход
  // общие с рабочим порталом — пока копия не рабочая, сервер их не меняет (src/lib/loadStatus.js).
  const loadStatus = deps.createLoadStatus ? deps.createLoadStatus({ db }) : createLoadStatus({ db, logger: app.log })
  // PostgREST — по сети или по сокету в общем томе, тем же путём, что у шлюза (src/lib/upstreamFetch.js).
  const pgrst = gatewayOn ? parseUpstream(config.dbGateway.upstream) : null
  const pgrstFetch = upstreamFetch(pgrst)
  const dataClient = (who) => new PostgrestClient(pgrst.base, {
    fetch: async (input, init = {}) => {
      const headers = new Headers(init.headers)
      headers.set('authorization', `Bearer ${await mint(who)}`)
      return pgrstFetch(input, { ...init, headers })
    },
  })

  // Свой вход: сессии, пароли, единая проверка «кто это» для маршрутов, шлюза и /api/auth.
  const authMode = config.authMode || 'supabase'
  const ownAuth = authMode !== 'supabase'
  const authBox = ownAuth ? createSecretBox(config.auth.keys) : null
  const sessions = ownAuth ? createSessions({
    db, box: authBox, logger: app.log,
    idleMs: (config.auth.idleDays ?? 14) * DAY_MS, absoluteMs: (config.auth.absoluteDays ?? 30) * DAY_MS,
    cacheMs: config.auth.sessionCacheMs ?? SESSION_DEFAULTS.cacheMs, ...deps.sessionOptions,
  }) : null
  const passwordVerifier = ownAuth ? (deps.createPasswordVerifier ? deps.createPasswordVerifier() : createPasswordVerifier()) : null
  const passwordBlocklist = ownAuth ? (deps.blocklist || loadBlocklist()) : null
  const authService = ownAuth ? createAuthService({
    db, sessions, box: authBox,
    verifier: passwordVerifier,
    blocklist: passwordBlocklist, mode: authMode, pilotIds: config.auth.pilotIds || [], logger: app.log,
    orgIssuer: config.oidc?.issuer || null,
  }) : null
  // Суперадминистратор (таблица superadmins) — с памятью на полминуты: спрашивается на каждом запросе своей сессии
  // только у тех, кто не одобрен, и у маршрутов администратора.
  const superadminCache = new Map()
  const isSuperadmin = authService ? async (userId) => {
    const hit = superadminCache.get(userId)
    if (hit && Date.now() - hit.at < SUPERADMIN_TTL_MS) return hit.value
    const value = await authService.isSuperadmin(userId)
    superadminCache.set(userId, { value, at: Date.now() })
    if (superadminCache.size > 2000) superadminCache.delete(superadminCache.keys().next().value)
    return value
  } : null
  // Неверные cookie и токены по адресу клиента — общий лимит для «кто это» и шлюза (src/lib/limits.js, authFailPerIp).
  const authFail = createRateLimit(limits.authFailPerIp || DEFAULT_LIMITS.authFailPerIp)

  // Вход через Keycloak su10 (AUTH_MODE=keycloak): поток входа, перепроверка сессий, связи и заявки, сверка группы.
  // fetch к Keycloak — подменяемый (тесты: свой Keycloak в памяти, адреса https — без послаблений в коде службы).
  const keycloak = authMode === 'keycloak'
  const kcFetch = deps.oidcFetch || globalThis.fetch
  const oidc = keycloak ? createOidc({ oidc: config.oidc, publicOrigin: config.auth.publicOrigin, box: authBox, fetch: kcFetch, log: app.log }) : null
  const o = config.oidc || {}
  // Admin API СУ-10 (только чтение): сверка группы доступа и реестр организаций — один клиент.
  const kcAdmin = (keycloak || authMode === 'own') && o.issuer && o.admin
    ? (deps.createKcAdmin || createKcAdmin)({ issuer: o.issuer, admin: o.admin, fetch: kcFetch }) : null
  // Организация учётки СУ-10 → контрагент (src/lib/auth/orgs.js). В режиме keycloak — всегда: решение при входе и перепроверке
  // идёт по кэшу реестра и связям. В режиме own — только для вкладки «Организации СУ-10» (связи готовят до переключения,
  // на вход по паролю они не влияют); нужен служебный клиент KC_ADMIN_*.
  const orgs = (keycloak && o.issuer) || (authMode === 'own' && kcAdmin) ? createOrgs({
    db, kcAdmin, issuer: o.issuer, sessions, userStatus, log: app.log, options: deps.orgsOptions,
  }) : null
  const recheck = keycloak ? createRecheck({
    db, oidc, sessions, box: authBox, log: app.log, orgs,
    recheckMs: (o.recheckSec ?? 300) * 1000, activityWindowMs: (o.activityWindowSec ?? 1800) * 1000, maxOfflineMs: (o.maxOfflineSec ?? 3600) * 1000,
    ...deps.recheckOptions,
  }) : null
  const orgAdmin = orgs && kcAdmin ? createOrgAdmin({ db, orgs, issuer: o.issuer, sessions, userStatus, log: app.log }) : null
  const identity = keycloak ? createIdentity({
    db, issuer: o.issuer, linkByEmail: Boolean(o.linkByEmail), sessions, createUserTx: authService.createUserTx, isSuperadmin, orgs, log: app.log,
  }) : null
  const accessSync = keycloak && kcAdmin ? createAccessSync({
    db, identity, sessions, issuer: o.issuer, linkByEmail: Boolean(o.linkByEmail), orgs, log: app.log,
    kcAdmin, options: deps.accessSyncOptions,
  }) : null
  if (keycloak && !o.admin) app.log.warn({}, 'kc access sync: KC_ADMIN_* не заданы — сверка группы СУ-10 выключена, заявки — только от входа')
  if (oidc) {
    // Discovery при запуске: Keycloak недоступен — служба всё равно работает (вход подождёт); issuer не тот — это настройка,
    // а не сбой: служба не запускается (выкладка откатится).
    app.addHook('onReady', async () => {
      try {
        await oidc.ready()
      } catch (err) {
        if (err?.code === 'OSP_OIDC_ISSUER') throw err
        app.log.warn({ code: err?.detail || err?.code }, 'oidc: discovery при запуске не прошёл — повтор при первом входе')
      }
    })
  }
  if (accessSync) app.decorate('accessSync', accessSync)
  if (orgs) app.decorate('orgs', orgs)
  if (accessSync && config.accessSyncTimer !== false) {
    const stopSync = accessSync.start((o.admin.syncIntervalSec ?? 300) * 1000)
    app.addHook('onClose', async () => stopSync())
  }

  const principal = ownAuth ? createPrincipalResolver({
    mode: authMode, verifyBearer: verifyUserToken, sessions, userStatus, isSuperadmin, pilotIds: config.auth.pilotIds || [],
    failLimit: authFail, recheck,
  }) : null
  const refuse = (reply, p) => {
    if (p.clear) clearSessionCookies(reply)
    reply.code(p.status).send({ error: p.message, code: p.code })
    return null
  }

  // Кто вошёл: своя сессия (cookie) или токен Supabase (заголовок); клиент данных — от его имени, чтобы
  // действовали правила по строкам.
  // preBody — вызов до чтения тела (маршруты с access.user({ preBody: true }), lib/access.js): тело бинарное и ещё не прочитано, его форма
  // не проверяется (для обычных маршрутов тело — объект JSON).
  const authenticate = async (request, reply, { preBody = false } = {}) => {
    const authHeader = request.headers.authorization
    if (!authHeader && ownAuth) {
      const p = await principal.resolve(request)
      if (p.kind === 'error') return refuse(reply, p)
      if (p.kind === 'anon') { reply.code(401).send({ error: 'Unauthorized' }); return null }
      const bad = csrfProblem(request, p, config.auth.publicOrigin)
      if (bad) { reply.code(403).send({ error: bad, code: 'OSP_CSRF' }); return null }
      if (!preBody && !bodyIsObject(request)) { reply.code(400).send({ error: 'Invalid JSON' }); return null }
      return { supabase: dataClient({ role: 'authenticated', user: p.user }), user: p.user, session: p.session,
        who: { userId: p.user.id, email: p.user.email || '' } }
    }
    if (!authHeader) { reply.code(401).send({ error: 'Unauthorized' }); return null }
    if (isSessionMode(authMode)) return refuse(reply, { status: 401, code: 'OSP_AUTH_MODE', message: 'Вход изменился — обновите страницу' })
    if (!config.supabaseUrl || !config.supabaseAnonKey) {
      reply.code(500).send({ error: 'Supabase env not configured' }); return null
    }
    const token = bearerToken(authHeader)
    if (!token) { reply.code(401).send({ error: 'Unauthorized' }); return null }
    let user
    let supabase
    if (gatewayOn) {
      // Данные — в базе Яндекса: клиент маршрута ходит в свой PostgREST от имени этого пользователя.
      user = await verifyUserToken(token)
      if (!user) { reply.code(401).send({ error: 'Unauthorized' }); return null }
      supabase = dataClient({ role: 'authenticated', user })
    } else {
      supabase = deps.createSupabase(config.supabaseUrl, config.supabaseAnonKey, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: SERVER_AUTH,
      })
      if (verifier) {
        try {
          user = await verifier.verify(token)
        } catch {
          reply.code(401).send({ error: 'Unauthorized' }); return null
        }
      } else {
        const { data, error } = await supabase.auth.getUser(token)
        if (error || !data?.user) { reply.code(401).send({ error: 'Unauthorized' }); return null }
        user = data.user
      }
    }
    if (!preBody && !bodyIsObject(request)) { reply.code(400).send({ error: 'Invalid JSON' }); return null }
    return { supabase, user, session: null, who: { userId: user.id, email: user.email || '' } }
  }

  let s3Client = null
  const getS3 = () => {
    const s3 = config.s3
    if (!s3.endpoint || !s3.bucket || !s3.accessKeyId || !s3.secretAccessKey) {
      throw new Error('S3 secrets are not configured (S3_ENDPOINT/S3_BUCKET/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY).')
    }
    s3Client ??= deps.createS3(s3)
    return s3Client
  }

  let anthropicClient = null
  const getAnthropic = () => (anthropicClient ??= deps.createAnthropic(config.anthropicApiKey))

  // Клиент Supabase со служебным ключом: данные (пока они там) и действия с учётками входа.
  let serviceClient = null
  const getSupabaseService = () =>
    (serviceClient ??= deps.createSupabase(config.supabaseUrl, config.supabaseServiceKey, { auth: SERVER_AUTH }))
  // Служебное чтение данных: при шлюзе — свой PostgREST с ролью service_role во внутреннем токене.
  const getServiceClient = () => (gatewayOn ? dataClient({ role: 'service_role' }) : getSupabaseService())

  const authAdmin = deps.createAuthAdmin ? deps.createAuthAdmin(config) : createAuthAdmin(getSupabaseService)
  const usersMirror = db ? createAuthUsersMirror({ db, authAdmin }) : null
  // Перед запросом шлюза: действия, которым мало базы.
  const beforeGateway = async ({ kind, name, who, request }) => {
    if (kind !== 'rpc' || who.role !== 'authenticated') return null
    if (ownAuth) {
      // Вход Supabase теперь принадлежит прежнему порталу (osp.root.sx): его учётки отсюда не меняются.
      // get_auth_users и admin_confirm_user_email — функции базы как есть. Удаление — надгробие и функция базы
      // одной транзакцией (повторный перенос учёток удалённую не воссоздаст); в PostgREST запрос не идёт.
      if (name !== 'admin_delete_user') return null
      let args = null
      try { args = JSON.parse(Buffer.from(request.body || '').toString('utf8')) } catch { /* ниже — отказ */ }
      const result = await authService.adminDeleteUser({
        who: { userId: who.user.id, email: who.user.email || '' }, targetUserId: args?.target_user_id,
      })
      if (result.ok) return { status: 204, body: null }
      return { status: result.status, body: { code: result.code, details: null, hint: null, message: result.message } }
    }
    if (name === 'get_auth_users') {
      // Список пользователей читает копию учёток в базе — освежаем её (сбой — покажем прежнюю).
      if (usersMirror && config.supabaseServiceKey) {
        await usersMirror.sync().catch((err) => request.log.warn({ msg: String(err?.message || err).slice(0, 120) }, 'auth users sync'))
      }
      return null
    }
    const action = AUTH_ADMIN_RPC[name]
    if (!action) return null
    // Репетиция переноса: вход у неё общий с рабочим порталом. Ни учётку входа, ни её строки в
    // проверочной копии не трогаем — отказ до обращения ко входу и к базе, кому бы то ни было.
    if (!isFinalLoad(await loadStatus.current())) {
      return { status: 409, body: { code: 'OSP_REHEARSAL', details: null, hint: null,
        message: 'Проверочная копия данных: учётки входа не изменяются. Действие станет доступно после переноса.' } }
    }
    // Вправе ли — тот же вопрос базе, что задаёт сама функция. Нет — пусть откажет она.
    const { data: isAdmin, error } = await dataClient(who).rpc('is_admin')
    if (error || isAdmin !== true) return null
    let args = null
    try { args = JSON.parse(Buffer.from(request.body || '').toString('utf8')) } catch { /* ниже — отказ */ }
    const id = args && typeof args.target_user_id === 'string' && UUID.test(args.target_user_id) ? args.target_user_id : null
    // Учётку не удалось назвать (не JSON, нет идентификатора): функцию базы не зовём — иначе строки
    // портала изменились бы, а учётка входа осталась прежней.
    if (!id) {
      return { status: 400, body: { code: 'OSP_AUTH_TARGET', details: null, hint: null,
        message: 'Не указана учётка: нужен target_user_id в теле запроса (JSON).' } }
    }
    try {
      await authAdmin[action](id)
    } catch (err) {
      request.log.error({ route: '/api/db/*', msg: String(err?.message || err).slice(0, 120) }, 'auth admin')
      return { status: 502, body: { code: 'OSP_AUTH', details: null, hint: null,
        message: 'Не удалось изменить учётку во входе. Данные портала не изменены — повторите действие.' } }
    }
    return null
  }

  // Пересчёт реестра расценок по расписанию — только если источники менялись (src/lib/registryRefresh.js).
  if (db && config.registryRefresh) {
    const stopRegistry = createRegistryRefresh({ db, log: app.log, ...deps.registryRefresh }).start()
    app.addHook('onClose', async () => stopRegistry())
  }

  // Позиции ВОР для расценки снабжением — заранее, раз в 10 минут (src/lib/supplyImport.js): разбор файлов в
  // отдельном процессе, запись — служебная, при барьере записи такт пропускается.
  if (db && config.supplyImport) {
    const supplyImport = createSupplyImport({ db, s3: getS3(), bucket: config.s3.bucket, log: app.log, ...deps.supplyImport })
    const stopSupplyImport = supplyImport.start({ isReadOnly })
    app.addHook('onClose', async () => stopSupplyImport())
    app.decorate('supplyImport', supplyImport)
  }

  // Договорные расценки из Larix.CPM: раз в день в выбранные базы (src/lib/larixSync.js). Когда пора —
  // решает база; такт раз в 5 минут лишь спрашивает. Сбой Larix на готовность службы не влияет.
  if (config.larix?.sync) {
    const larixSync = createLarixSync({
      client: (deps.createLarixClient || createLarixClient)(config.larix),
      targets: buildLarixTargets(config, { db, deps }),
      log: app.log,
      secrets: larixSecrets(config),
      options: deps.larixOptions,
    })
    const stopLarix = larixSync.start({ isReadOnly })
    app.addHook('onClose', async () => stopLarix())
    app.decorate('larixSync', larixSync)
  }

  // Сверка договоров с папками Signal (src/lib/signalJobs.js, signalSync.js, routes/signal.js): очередь пересчёта и обход Signal.
  // Возможность включена, когда SIGNAL_SYNC=1, есть своя база и в ней схема нужной версии (проверка при запуске и раз в 5 минут);
  // иначе маршруты отвечают «выключено», таймеры не стартуют, портал работает как раньше. Ошибка проверки схемы запуск не роняет.
  // Обход (signalSync) стартует, только если задано подключение к Signal; очередь работает и без него — она читает свой снимок.
  // Ошибка в настройках SIGNAL_* и SIGNAL_SYNC=1 без своей базы (OSP_DB_URL) службу не роняют (В-8): возможность выключена с причиной
  // config_invalid, остальной портал работает. Имена неверных переменных — в журнале службы, во вкладке «Signal» у администратора
  // (configErrors) и в /api/health (там только 'config_invalid'); значений нигде нет.
  let signalCtx = null
  const signalErrors = config.signal?.sync ? [...(config.signal.configErrors || []), ...(db ? [] : ['OSP_DB_URL'])] : []
  if (signalErrors.length) {
    app.log.error({ vars: signalErrors, problems: (config.signal.configIssues || []).map((i) => `${i.name}: ${String(i.text).replace(/^SIGNAL_\w+:\s*/, '')}`) },
      'signal: настройки SIGNAL_* неверны или нет OSP_DB_URL — сверка с Signal выключена (config_invalid), остальной портал работает')
    signalCtx = { config: { ...config.signal, configErrors: signalErrors }, api: null, capability: createDisabledCapability('config_invalid'), jobs: null, sync: null, timers: () => false }
    app.decorate('signal', signalCtx)
  } else if (db && config.signal?.sync) {
    // deps.signalClient — только для тестов (allowLoopback: http и порт только к 127.0.0.1, не из окружения).
    const client = createSignalClient({ ...config.signal, ...deps.signalClient, log: app.log })
    const api = createSignalApi({ client })
    // Такты очереди и обхода стартуют один раз, когда возможность впервые включена (config.signal.timers === false — только в тестах).
    let timersOn = false
    const startSignalTimers = () => {
      if (timersOn || config.signal.timers === false) return
      timersOn = true
      jobs.start()
      if (api.configured) syncRunner.start()
    }
    const capability = createSignalCapability({ db, log: app.log, onChange: (active) => { if (active) startSignalTimers() }, ...deps.signalCapability })
    const jobs = createSignalJobs({ db, log: app.log, isReadOnly, isActive: capability.active, documentTargets: capability.documentTargets,
      config: config.signal, now: deps.now, ...deps.signalJobs })
    // Обход не работает, пока возможность выключена (схему убрали откатом): такт пропускается как при барьере записи.
    const syncReadOnly = () => isReadOnly() || !capability.active()
    const syncRunner = createSignalSync({ db, api, isReadOnly: syncReadOnly, documentTargets: capability.documentTargets,
      log: app.log, config: config.signal, now: deps.now, ...deps.signalSync })
    app.addHook('onReady', async () => {
      await capability.refresh()
      capability.start()
    })
    app.addHook('onClose', async () => {
      capability.stop()
      await jobs.stop()
      await syncRunner.stop()
    })
    // Загрузка файла заявки в Signal (src/lib/signalUpload.js, routes/signalUpload.js): отдельный ключ записи — второй экземпляр
    // клиента со списком allow (пять операций создания) и retries: 0. Клиент чтения выше не меняется. Неверная настройка SIGNAL_UPLOAD*,
    // нет ключа чтения или хранилища — выключена только загрузка (причина — в журнале службы), сверка работает.
    // deps.signalUpload — только для тестов: { s3 — подставное хранилище, options — allowLoopback и пределы }.
    const upCfg = config.signal.upload || { enabled: false, issues: [] }
    let upload = { uploader: null, reason: 'not_enabled' }
    if (upCfg.enabled) {
      const storage = deps.signalUpload?.s3 || (configuredParts(config).s3 ? createUploadStorage({ s3: getS3(), bucket: config.s3.bucket }) : null)
      if (upCfg.issues?.length) {
        app.log.error({ vars: upCfg.issues.map((i) => i.name), problems: upCfg.issues.map((i) => `${i.name}: ${String(i.text)}`) },
          'signal upload: настройки SIGNAL_UPLOAD* неверны — загрузка в Signal выключена, сверка работает')
        upload = { uploader: null, reason: 'config_invalid' }
      } else if (!api.configured) upload = { uploader: null, reason: 'no_read_key' }
      else if (!storage) upload = { uploader: null, reason: 'no_storage' }
      else {
        const writeClient = createSignalClient({
          ...config.signal, ...deps.signalClient, clientId: upCfg.clientId, clientSecret: upCfg.clientSecret, scopes: [...SIGNAL_WRITE_SCOPES],
          allow: SIGNAL_WRITE_ALLOW, retries: 0, log: app.log,
        })
        const uploader = createSignalUpload({
          readApi: api, writeApi: createSignalWriteApi({ client: writeClient }), s3: storage, isReadOnly, log: app.log,
          options: { uploadHosts: upCfg.hosts, fileUrlTemplate: config.signal.uiFileUrl, maxBytes: upCfg.maxBytes, pageEnd: config.signal.pageEnd,
            ...deps.signalUpload?.options },
        })
        upload = { uploader, reason: null }
        app.addHook('onClose', async () => writeClient.close())
      }
    }
    signalCtx = { config: config.signal, api, capability, jobs, sync: syncRunner, timers: () => timersOn, upload }
    app.decorate('signal', signalCtx)
  }

  // Живые ВОР EstiMat: обнаружение API, привязка и опрос только связанных источников. Данные только своего портала
  // (OSP_DB_URL + шлюз Яндекса). Без ESTIMAT_LIVE нет фоновых запросов к EstiMat, даже при старом ESTIMAT_SYNC=1.
  const estimatDb = gatewayOn ? db : null
  const estimatCtx = createEstimatRuntime({ db: estimatDb, config: config.estimat, log: app.log, deps, canDiscover: () => !isReadOnly() })
  // Барьер фактической записи, а не доступности ключа: 401/403 уже начатого
  // HTTP гасит capability, но должен сохранить отказ источника (не оставлять
  // прежний ok). Новые команды/опрос/ремонт кэша дополнительно проверяют active.
  const estimatReadOnly = () => isReadOnly() || !estimatCtx.config.live || !estimatCtx.capability.liveSchemaReady() || estimatCtx.abortSignal.aborted
  estimatCtx.store = estimatDb ? createEstimatLiveStore({ db: estimatDb, now: deps.now,
    maxBytes: estimatCtx.config.contentMaxBytes, isReadOnly: estimatReadOnly }) : null
  estimatCtx.jobs = estimatCtx.store ? createEstimatLiveJobs({ runtime: estimatCtx, store: estimatCtx.store,
    now: deps.now, log: app.log, isReadOnly, tickMs: deps.estimatLiveJobs?.tickMs }) : null
  estimatCtx.integration = estimatCtx.store ? createEstimatIntegrationStore({ db: estimatDb, liveStore: estimatCtx.store,
    now: deps.now, publicOrigin: config.auth?.publicOrigin, maxBytes: estimatCtx.config.contentMaxBytes,
    intervalSec: estimatCtx.config.liveIntervalSec, isReadOnly: () => estimatReadOnly() || !estimatCtx.capability.inboundSchemaReady() }) : null
  // Для принятия S3 не нужен. Адаптер создаётся лениво только при работе
  // с готовой книгой; отсутствие настроек не вызывает внешний GET content.
  const releaseStorageReady = () => Boolean(estimatDb && (deps.estimatRelease?.storage ||
    (config.s3?.endpoint && config.s3.bucket && config.s3.accessKeyId && config.s3.secretAccessKey)))
  let releaseStorage = null
  const getReleaseStorage = () => {
    if (!releaseStorageReady()) throw new EstimatReleaseError('storage_unavailable')
    releaseStorage ??= deps.estimatRelease?.storage || createEstimatReleaseStorage({ s3: getS3(), bucket: config.s3.bucket })
    return releaseStorage
  }
  const storage = Object.fromEntries(['put','head','delete','sign'].map(method => [method, (...args) => getReleaseStorage()[method](...args)]))
  const releaseReadOnly = () => estimatReadOnly() || !estimatCtx.capability.releaseSchemaReady()
  estimatCtx.releaseStorageReady = releaseStorageReady
  estimatCtx.release = estimatCtx.store ? createEstimatReleaseStore({ db: estimatDb, liveStore: estimatCtx.store,
    runtime: estimatCtx, storage, now: deps.now, isReadOnly: releaseReadOnly, intervalSec: estimatCtx.config.liveIntervalSec,
    maxBytes: estimatCtx.config.contentMaxBytes, log: app.log, createSnapshot: deps.estimatRelease?.createSnapshot,
    checkBook: deps.estimatRelease?.checkBook, memoryInfo: deps.estimatRelease?.memoryInfo, sleep: deps.estimatRelease?.sleep }) : null
  // Публикация уже сформированной книги не делает внешнего чтения EstiMat;
  // загрузка базиса не требует даже S3. Хранилище резервируем лениво.
  const publicationStorageReady = () => Boolean(estimatDb && (deps.estimatPublication?.storage ||
    (config.s3?.endpoint && config.s3.bucket && config.s3.accessKeyId && config.s3.secretAccessKey)))
  let publicationStorage = null
  const getPublicationStorage = () => {
    if (!publicationStorageReady()) throw new EstimatPublicationError('storage_unavailable')
    publicationStorage ??= deps.estimatPublication?.storage || createEstimatPublicationStorage({ s3: getS3(), bucket: config.s3.bucket })
    return publicationStorage
  }
  const publicationAdapter = Object.fromEntries(['head','copy','delete'].map(method => [method, (...args) => getPublicationStorage()[method](...args)]))
  const publicationReadOnly = () => estimatReadOnly() || !estimatCtx.capability.publicationSchemaReady()
  estimatCtx.publicationStorageReady = publicationStorageReady
  estimatCtx.publication = estimatDb ? createEstimatPublicationStore({ db: estimatDb, storage: publicationAdapter,
    now: deps.now, isReadOnly: publicationReadOnly, abortSignal: estimatCtx.abortSignal }) : null
  app.decorate('estimat', estimatCtx)
  app.addHook('onReady', async () => {
    // Не задерживаем запуск остального портала проверкой внешней системы.
    if (config.estimat?.timers !== false && estimatDb && estimatCtx.config.live && !estimatCtx.config.configErrors.length) {
      estimatCtx.capability.start()
      estimatCtx.jobs?.start()
    }
  })
  // Отменить HTTP, очередь снимков и опрос, дождаться начатой обработки до закрытия базы.
  app.addHook('preClose', async () => {
    await Promise.all([estimatCtx.stop(), estimatCtx.jobs?.stop()])
    await estimatCtx.release?.idle()
  })

  // Ключи API для смежных систем: выпуск в «Администрировании», проверка на /api/rates/*, журнал вызовов
  // (src/lib/apiKeys.js). Ключи из RATES_API_KEYS заносятся в список при запуске; таблиц ещё нет — повтор по такту.
  const apiKeys = createApiKeyStore({ db, envEntries: parseRatesKeys(config.ratesApiKeys || [], app.log), log: app.log, isReadOnly, source: security.apiKeysSource })
  if (security.apiKeysSource === 'env') app.log.warn('api keys: OSP_API_KEYS_SOURCE=env — ключи из настроек сервера действуют и без базы (только до миграции 20261111)')
  app.decorate('apiKeys', apiKeys)
  if (db) {
    let envSynced = false
    let running = null, releaseCleanup = null, publicationCleanup = null
    const tickRelease = () => {
      if (!estimatCtx.release || releaseReadOnly() || !releaseStorageReady()) return null
      releaseCleanup ??= estimatCtx.release.cleanupReleaseObjects({ limit: 20,
        signal: AbortSignal.any([estimatCtx.abortSignal, AbortSignal.timeout(60_000)]), deadlineAt: performance.now()+60_000 })
        .catch(err => {
          if (err?.noSchema) estimatCtx.capability.releaseSchemaFailed()
          app.log.warn({ code: err?.code || 'estimat_unavailable' }, 'estimat: уборка выпусков отложена')
        }).finally(() => { releaseCleanup = null })
      return releaseCleanup
    }
    const tickPublication = () => {
      if (!estimatCtx.publication || publicationReadOnly() || !publicationStorageReady()) return null
      publicationCleanup ??= estimatCtx.publication.cleanupPublicationObjects({ limit: 20,
        signal: AbortSignal.any([estimatCtx.abortSignal, AbortSignal.timeout(60_000)]), deadlineAt: performance.now()+60_000 })
        .catch(err => {
          if (err?.noSchema) estimatCtx.capability.publicationSchemaFailed()
          app.log.warn({ code: err?.code || 'publication_unavailable' }, 'estimat: уборка копий публикации отложена')
        }).finally(() => { publicationCleanup = null })
      return publicationCleanup
    }
    const tick = () => {
      running ??= Promise.all([
        envSynced ? null : apiKeys.syncEnv().then((r) => {
          if (r.skipped) return
          envSynced = true
          app.log.info(r, 'api keys from server settings')
        }),
        apiKeys.cleanup(),
        tickRelease(),
        tickPublication(),
        // Идемпотентные ответы — не меньше суток, активный lease не удаляется.
        !estimatCtx.integration || estimatReadOnly() || !estimatCtx.capability.inboundSchemaReady()
          ? null : estimatCtx.integration.cleanupRequests({ limit: 100 }),
        // Незавершённые загрузки файлов старше часа (src/lib/uploadIntents.js); при барьере записи и без хранилища — нет.
        isReadOnly() || !config.s3?.bucket ? null : (() => {
          let s3
          try { s3 = getS3() } catch { return null }
          // Записи о .md заявок (служебный пользователь) — только на окончательной загрузке: на репетиции хранилище общее с
          // рабочим порталом, и уборка удалила бы живые тексты.
          return Promise.resolve(gatewayOn ? loadStatus.current() : null)
            .then((load) => cleanupUploadIntents({ db, s3, bucket: config.s3.bucket, log: app.log, finalLoad: isFinalLoad(load) }))
            .then((r) => { if (r.removed) app.log.info(r, 'upload intents cleaned') })
        })(),
      ]).catch((err) => app.log.warn({ code: err?.code || err?.name }, 'api keys maintenance'))
        .finally(() => { running = null })
    }
    app.addHook('onReady', async () => tick())
    const timer = setInterval(tick, API_KEYS_TICK_MS)
    timer.unref()
    app.addHook('preClose', async () => {
      clearInterval(timer)
      await running
      await releaseCleanup
      await publicationCleanup
      await apiKeys.idle()
    })
  }

  const limiters = {
    loginIp: createRateLimit(limits.loginPerIp || DEFAULT_LIMITS.loginPerIp),
    authAdmin: createRateLimit(limits.authAdminPerUser || DEFAULT_LIMITS.authAdminPerUser),
    dbAnon: createRateLimit(limits.dbAnonPerIp || DEFAULT_LIMITS.dbAnonPerIp),
    authPassword: createRateLimit(limits.authPasswordPerUser || DEFAULT_LIMITS.authPasswordPerUser),
    dbSelf: createRateLimit(limits.dbSelfRegisteredPerUser || DEFAULT_LIMITS.dbSelfRegisteredPerUser),
    dbRestrictedKey: createConcurrency(limits.dbRestrictedConcurrentPerKey || DEFAULT_LIMITS.dbRestrictedConcurrentPerKey),
    dbRestrictedTotal: createConcurrency(limits.dbRestrictedConcurrentTotal || DEFAULT_LIMITS.dbRestrictedConcurrentTotal),
    dbContractor: createRateLimit(limits.dbContractorPerUser || DEFAULT_LIMITS.dbContractorPerUser),
    dbContractorTotal: createConcurrency(limits.dbContractorConcurrentTotal || DEFAULT_LIMITS.dbContractorConcurrentTotal),
    authFail,
    dbBodyBudget: createByteBudget(limits.dbBodyBudgetBytes || DEFAULT_LIMITS.dbBodyBudgetBytes),
    dbLargeBodyKey: createConcurrency(limits.dbLargeBodyPerKey || DEFAULT_LIMITS.dbLargeBodyPerKey),
    dbLargeBodyBytes: limits.dbLargeBodyBytes || DEFAULT_LIMITS.dbLargeBodyBytes,
    signupIp: createRateLimit(limits.signupPerIp || DEFAULT_LIMITS.signupPerIp),
    signupTotal: createRateLimit(limits.signupTotal || DEFAULT_LIMITS.signupTotal),
    signupChallenge: createRateLimit(limits.signupChallengePerIp || DEFAULT_LIMITS.signupChallengePerIp),
    signupToken: createRateLimit(limits.signupTokenPerIp || DEFAULT_LIMITS.signupTokenPerIp),
    oidcPerIp: createRateLimit(limits.oidcPerIp || DEFAULT_LIMITS.oidcPerIp),
    aiRate: createRateLimit(limits.aiPerUser),
    aiUser: createConcurrency(limits.aiConcurrentPerUser),
    aiTotal: createConcurrency(limits.aiConcurrentTotal),
    presignRate: createRateLimit(limits.presignPerUser),
    ratesRate: createRateLimit(limits.ratesPerKey),
    ratesKey: createConcurrency(limits.ratesConcurrentPerKey),
    // Выгрузка заявок ДП/ДС: запросы на ключ и (для GET /files/:id) одновременные скачивания на ключ.
    docReviewRate: createRateLimit(limits.docReviewPerKey || DEFAULT_LIMITS.docReviewPerKey),
    docReviewDownloads: createConcurrency(limits.docReviewDownloadsPerKey || DEFAULT_LIMITS.docReviewDownloadsPerKey),
    // Служебные ключи («Тендеры», «Заявки на ДС»): запросы на ключ в минуту и одновременно (шлюз /api/db и файлы).
    serviceApiRate: createRateLimit(limits.serviceApiPerKey || DEFAULT_LIMITS.serviceApiPerKey),
    serviceApiConcurrent: createConcurrency(limits.serviceApiConcurrentPerKey || DEFAULT_LIMITS.serviceApiConcurrentPerKey),
    // Клиентский ключ «Заявки на ДС: только создание» (routes/dcRequestsCreate.js).
    dcRequestsCreateRate: createRateLimit(limits.dcRequestsCreatePerKey || DEFAULT_LIMITS.dcRequestsCreatePerKey),
    dcRequestsCreateConcurrent: createConcurrency(limits.dcRequestsCreateConcurrentPerKey || DEFAULT_LIMITS.dcRequestsCreateConcurrentPerKey),
    // Сверка с Signal: сверка по снимку — 60 в минуту на пользователя, решения и правки администратора — 30, ручной обход — 1.
    signalMatch: createRateLimit(limits.signalMatchPerUser || { max: 60, windowMs: 60_000 }),
    signalWrite: createRateLimit(limits.signalWritePerUser || { max: 30, windowMs: 60_000 }),
    signalSync: createRateLimit(limits.signalSyncPerUser || { max: 1, windowMs: 60_000 }),
    // Загрузка файла заявки в Signal: контекст, папки и загрузка — 60 в минуту на пользователя (одновременно — не больше двух на процесс).
    signalUpload: createRateLimit(limits.signalUploadPerUser || { max: 60, windowMs: 60_000 }),
    estimatAdmin: createRateLimit(limits.estimatAdminPerUser || { max: 30, windowMs: 60_000 }),
    estimatRelease: createRateLimit(limits.estimatReleasePerUser || { max: 30, windowMs: 60_000 }),
    estimatRefresh: createRateLimit(limits.estimatRefreshPerUser || { max: 10, windowMs: 60_000 }),
    estimatInboundRead: createRateLimit(limits.estimatInboundReadPerKey || { max: 120, windowMs: 60_000 }),
    estimatInboundWrite: createRateLimit(limits.estimatInboundWritePerKey || { max: 30, windowMs: 60_000 }),
    // Внешний API «Контрагенты» (routes/counterparties.js): запросы на ключ и одновременные запросы на ключ — как у расценок.
    counterpartiesRate: createRateLimit(limits.counterpartiesPerKey || DEFAULT_LIMITS.counterpartiesPerKey),
    counterpartiesBusy: createConcurrency(limits.counterpartiesConcurrentPerKey || DEFAULT_LIMITS.counterpartiesConcurrentPerKey),
    // Загрузка выгрузки «Контур.Фокус» (routes/counterpartiesImports.js): свои запросы и одновременные загрузки на ключ и общий бюджет памяти под тела.
    counterpartiesImportRate: createRateLimit(limits.counterpartiesImportPerKey || DEFAULT_LIMITS.counterpartiesImportPerKey),
    counterpartiesImportBusy: createConcurrency(limits.counterpartiesImportConcurrentPerKey || DEFAULT_LIMITS.counterpartiesImportConcurrentPerKey),
    counterpartiesImportBudget: createByteBudget(limits.counterpartiesImportBodyBudgetBytes || DEFAULT_LIMITS.counterpartiesImportBodyBudgetBytes),
    counterpartiesImportKeyBudget: createKeyedByteBudget(limits.counterpartiesImportKeyBytes || DEFAULT_LIMITS.counterpartiesImportKeyBytes),
    // «Контур.Фокус», приём файла сотрудником портала (routes/counterpartyFocus.js): свои пределы на сотрудника (запросы в минуту, одновременные загрузки,
    // доля сотрудника в общем бюджете) — числа те же, что у ключа API; сам общий бюджет памяти под тела (counterpartiesImportBudget) — один с внешним API.
    focusUserImportRate: createRateLimit(limits.focusUserImportPerUser || DEFAULT_LIMITS.counterpartiesImportPerKey),
    focusUserImportBusy: createConcurrency(limits.focusUserImportConcurrentPerUser || DEFAULT_LIMITS.counterpartiesImportConcurrentPerKey),
    focusUserImportBudget: createKeyedByteBudget(limits.focusUserImportBytes || DEFAULT_LIMITS.counterpartiesImportKeyBytes),
    // Срок на передачу тела загрузки (не ограничитель, а настройки): routes/counterpartiesImports.js.
    counterpartiesImportBodyTimeout: {
      baseMs: limits.counterpartiesImportBodyBaseMs ?? DEFAULT_LIMITS.counterpartiesImportBodyBaseMs,
      bytesPerSec: limits.counterpartiesImportBodyMinBytesPerSec || DEFAULT_LIMITS.counterpartiesImportBodyMinBytesPerSec,
    },
  }

  app.setErrorHandler((err, request, reply) => {
    if (err.code === 'FST_ERR_CTP_INVALID_JSON_BODY' || err.code === 'FST_ERR_CTP_EMPTY_JSON_BODY' || err instanceof SyntaxError) {
      return reply.code(400).send({ error: 'Invalid JSON' })
    }
    if (err.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || err.statusCode === 413) {
      return reply.code(413).send({ error: 'Слишком большой запрос' })
    }
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message })
    if (dbUnavailable(err) || dbUnavailable(err?.cause)) {
      request.log.error({ route: request.routeOptions?.url, code: String(err?.code || err?.cause?.code || 'CONNECT') }, 'db unavailable')
      return reply.code(503).send({ error: DB_UNAVAILABLE_TEXT, code: DB_UNAVAILABLE })
    }
    request.log.error({ route: request.routeOptions?.url, msg: err.message }, 'unhandled')
    return reply.code(500).send({ error: 'Internal error' })
  })

  app.setNotFoundHandler((request, reply) => reply.code(404).send({ error: 'Not found' }))

  // В ответах — подписанные ссылки и данные реестра: ни браузер, ни прокси их не кешируют. Своё правило может
  // поставить только сам маршрут и только на удачный ответ — сейчас это одна миниатюра обложки (routes/covers.js).
  app.addHook('onSend', async (request, reply, payload) => {
    if (!reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store')
    return payload
  })

  // Каждый запрос пишет nginx контейнера сайта (адрес клиента, метод, путь, код). Здесь — то, что нужно при разборе:
  // запись, отказ, сбой, медленное чтение. Удачное быстрое чтение шлюза и проверка живости строк не добавляют:
  // таких запросов большинство, а журнал контейнера ограничен по размеру и вытеснял бы полезное.
  app.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions?.url || 'not-found'
    const ms = Math.round(reply.elapsedTime)
    const ok = reply.statusCode < 400
    if (ok && route === '/api/health') return
    if (ok && route === GATEWAY_URL && ms < SLOW_READ_MS && (request.method === 'GET' || request.method === 'HEAD')) return
    // Имя таблицы или функции — не данные; параметров и тел в журнале нет, как и раньше.
    const name = request.dbCall?.name
    request.log.info({ method: request.method, route, status: reply.statusCode, ms, ...(name ? { name } : {}) }, 'request')
  })

  // Права — на маршруте: без config.access маршрут не регистрируется (закрыто по умолчанию),
  // открытые адреса — только из утверждённого списка. Ставится до первого маршрута.
  installAccess(app, { authenticate, limiters, openRoutes: OPEN_ROUTES.filter(r => !r.newPortalOnly || estimatDb), userStatus, isSuperadmin })
  const openReason = (method, url) => OPEN_ROUTES.find((r) => r.method === method && r.url === url).reason

  app.route({
    method: 'GET',
    url: '/api/health',
    config: { access: access.open(openReason('GET', '/api/health')) },
    handler: async () => {
      const configured = configuredParts(config)
      // Сверка Signal «настроена», только если она ещё и включена: схема в базе есть (проверка возможности).
      // Неверные настройки SIGNAL_* — 'config_invalid' (без имён и значений: адрес открытый).
      if (signalErrors.length) configured.signal = 'config_invalid'
      else if (configured.signal) configured.signal = Boolean(signalCtx?.capability.active())
      return { ok: true, service: 'osp-api', configured }
    },
  })

  // Готовность: зависимости действительно отвечают с текущими ключами. 200 — только если каждая
  // обязательная (config.required, OSP_API_REQUIRE) ответила «ok»; необязательные проверяются и
  // показываются, но не решают. Только изнутри сервера (api-deploy.sh, ручная проверка): через nginx
  // (есть X-Forwarded-For) — 404.
  app.route({ method: 'GET', url: '/api/ready', config: { access: access.open(openReason('GET', '/api/ready')) }, handler: async (request, reply) => {
    if (request.headers['x-forwarded-for'] || !LOOPBACK.has(request.socket.remoteAddress)) {
      return reply.code(404).send({ error: 'Not found' })
    }
    const parts = configuredParts(config)
    const checks = {}
    const run = async (name, configured, fn) => {
      if (!configured) { checks[name] = 'not_configured'; return }
      const controller = new AbortController()
      try {
        await withTimeout(fn(controller.signal), READY_TIMEOUT_MS)
        checks[name] = 'ok'
      } catch (e) {
        controller.abort()
        checks[name] = 'fail'
        request.log.warn({ check: name, msg: String(e?.name || '') + ': ' + String(e?.message || e).slice(0, 200) }, 'ready')
      }
    }
    await Promise.all([
      run('supabase', parts.supabase, (signal) => deps.checkSupabase(config, signal)),
      run('s3', parts.s3, () => deps.checkS3(getS3(), config.s3.bucket)),
      run('anthropic', parts.anthropic, () => deps.checkAnthropic(getAnthropic())),
      run('db', Boolean(db), () => db.read(null, (tx) => tx.query('select 1'))),
      // Свой вход: канарейка ключа расшифровывается, у каждой строки паролей ключ есть в окружении.
      run('auth', ownAuth, () => authService.readyCheck()),
      // Шлюз: PostgREST отвечает, его секрет и учётка совпадают с нашими, база за ним читается.
      run('gateway', gatewayOn, async () => {
        const { error } = await dataClient({ role: 'service_role' }).from('app_settings').select('key').limit(1)
        if (error) throw new Error(`gateway ${error.code || error.message}`)
      }),
    ])
    // Секрет подписи сверяется с публичным ключом сайта: чужой секрет дал бы 401 на каждый вход.
    if (!verifier) checks.token = 'not_configured'
    else {
      const match = await verifier.matchesProjectKey(config.supabaseAnonKey)
      checks.token = match === null ? 'unchecked' : match ? 'ok' : 'fail'
    }
    const required = config.required || READY_PARTS
    const ok = required.every((name) => checks[name] === 'ok') && READY_OPTIONAL.every((name) => checks[name] !== 'fail')
    // С какой копией данных работает сервер за шлюзом: rehearsal — репетиция (файлы и учётки входа
    // рабочего портала защищены), final — рабочая, unknown — отметка не читается (защита включена).
    const data = gatewayOn ? { data: (await loadStatus.current())?.status || 'unknown' } : {}
    const recovery = db ? { inRecovery: db.recovery() } : {}
    // Вход через СУ-10 — справочно, вне готовности: сбой Keycloak не должен откатывать выкладку (работающие продолжают час).
    let sso = {}
    if (oidc) {
      try { await withTimeout(oidc.check(), READY_TIMEOUT_MS); sso = { oidc: 'ok' } } catch { sso = { oidc: oidc.status() === 'issuer_mismatch' ? 'issuer_mismatch' : 'unavailable' } }
    }
    return reply.code(ok ? 200 : 503).send({ ok, checks, required, ...data, ...recovery, ...sso })
  } })

  // Очистка своего входа: просроченные сессии, давние неудачи, старый журнал (src/lib/auth/service.js).
  if (ownAuth && db && config.authCleanup !== false) {
    const timer = setInterval(() => {
      authService.cleanup()
        .then((n) => { if (n && (n.sessions || n.failures || n.events)) app.log.info({ ...n }, 'auth cleanup') })
        .catch((err) => app.log.warn({ code: err?.code, msg: String(err?.message || err).slice(0, 120) }, 'auth cleanup'))
    }, AUTH_CLEANUP_MS)
    timer.unref()
    app.addHook('onClose', async () => clearInterval(timer))
  }

  // Регистрация подрядчика на сайте. Открыта, только если всё на месте: свой вход, флаг и (в режиме email) почта. Чего-то нет —
  // маршруты отвечают 404, страница формы не показывает; портал работает как раньше. Заявки администратору видны и при
  // закрытой: они могли остаться. Письма — очередью отдельным тактом (src/lib/auth/mailOutbox.js); в режиме manual их нет.
  const signupConfig = config.signup || {}
  const signupOptions = signupConfig.dailyTotal ? { dailyTotal: signupConfig.dailyTotal, ...deps.signupOptions } : deps.signupOptions
  const signupMailReady = Boolean(signupConfig.mailFrom && (signupConfig.smtpUrl || deps.createMailTransport))
  const signupWanted = Boolean(signupConfig.enabled)
  const signupMode = signupConfig.mode === 'manual' ? 'manual' : 'email'
  const signupByMail = signupMode === 'email'
  const signupUsable = signupWanted && authMode === 'own' && Boolean(db) && (!signupByMail || signupMailReady)
  if (signupWanted && !signupUsable) {
    app.log.error({ authMode, mode: signupMode, mail: signupMailReady, db: Boolean(db) }, signupByMail
      ? 'signup: регистрация подрядчиков закрыта — нужны AUTH_MODE=own, OSP_DB_URL, OSP_SMTP_URL и OSP_MAIL_FROM'
      : 'signup: регистрация подрядчиков закрыта — нужны AUTH_MODE=own и OSP_DB_URL')
  }
  let mailOutbox = null
  let pow = null
  if (signupUsable) pow = deps.proofOfWork || createProofOfWork()
  if (signupUsable && signupByMail) {
    // Транспорт создаётся при первой отправке: nodemailer не нужен службе, пока регистрация закрыта.
    let transport = null
    const lazyTransport = { sendMail: async (message) => {
      transport ??= await (deps.createMailTransport ? deps.createMailTransport(signupConfig) : createSmtpTransport(signupConfig.smtpUrl))
      return transport.sendMail(message)
    } }
    mailOutbox = createMailOutbox({
      db, box: authBox, transport: lazyTransport, from: signupConfig.mailFrom, replyTo: signupConfig.replyTo, log: app.log, isReadOnly, options: deps.outboxOptions,
    })
    const stopOutbox = mailOutbox.start()
    app.addHook('onClose', async () => stopOutbox())
  }
  const signupAdmin = ownAuth && db ? createSignup({
    db, box: authBox, verifier: passwordVerifier, blocklist: passwordBlocklist, sessions,
    // Без почты письма не ставятся: заявки решаются, а уведомлять нечем: в режиме manual администратор сообщает заявителю сам.
    mail: mailOutbox || { enqueue: async () => {} },
    publicOrigin: config.auth.publicOrigin, notifyEmail: signupConfig.notifyEmail,
    domainAcceptsMail: deps.domainAcceptsMail, log: app.log, options: signupOptions, mode: signupMode,
  }) : null
  const signup = signupUsable ? signupAdmin : null
  if (signup && config.authCleanup !== false) {
    const timer = setInterval(() => {
      signup.cleanup()
        .then((n) => { if (n && (n.expired || n.registrations || n.resets)) app.log.info({ ...n }, 'signup cleanup') })
        .catch((err) => { if (err?.code !== '42P01') app.log.warn({ code: err?.code, msg: String(err?.message || err).slice(0, 120) }, 'signup cleanup') })
    }, AUTH_CLEANUP_MS)
    timer.unref()
    app.addHook('onClose', async () => clearInterval(timer))
  }
  // Позиции ВОР для кабинета подрядчика — заранее, на сервере: учётке с регистрации файл ВОР не отдаётся (src/lib/bidPositions.js).
  // С 24.11.2026 расценка на сайте — основной путь у всех подрядчиков: позиции с сервера берёт и кабинет подрядчика от администратора
  // (без скачивания и разбора книги в браузере), поэтому служба идёт и там, где включён разбор ВОР для снабжения (OSP_SUPPLY_IMPORT=1).
  if ((signupUsable || (db && config.supplyImport)) && configuredParts(config).s3 && !deps.noBidPositions) {
    const bidPositions = createBidPositions({ db, s3: getS3(), bucket: config.s3.bucket, log: app.log, ...deps.bidPositions })
    const stopBidPositions = bidPositions.start({ isReadOnly })
    app.addHook('onClose', async () => stopBidPositions())
    app.decorate('bidPositions', bidPositions)
  }
  // SHA-256 файлов заявок и договоров для выгрузки на ПК (src/lib/docReviewHashes.js): раз в час, только при OSP_DOC_REVIEW=1 и своей базе
  // с хранилищем. Порция — до 20 файлов или 2 ГБ; при барьере записи не работает. Ручная команда — src/doc-review-cli.js.
  if (db && config.docReview?.enabled && configuredParts(config).s3) {
    const docReviewHashes = createDocReviewHashTick({
      hashes: createDocReviewHashes({ db, s3: getS3(), bucket: config.s3.bucket, isReadOnly, options: deps.docReviewHashes?.hashes }),
      isReadOnly, log: app.log, options: deps.docReviewHashes,
    })
    const stopDocReviewHashes = docReviewHashes.start()
    // До закрытия базы: начатый расчёт прерывается, ожидается его окончание.
    app.addHook('preClose', async () => stopDocReviewHashes())
    app.decorate('docReviewHashes', docReviewHashes)
  }
  // Импорт выгрузок «Контур.Фокус» (src/lib/focusImportWorker.js): очередь заданий и воркер внутри службы. Объект app.focusImport есть, когда есть своя
  // база: приём (enqueue) и воркер включаются флагом OSP_FOCUS_IMPORT=1 и закреплённой границей выпуска (файл required-capabilities рядом с
  // OSP_DB_READONLY_FILE); иначе enqueue отказывает кодом «disabled», воркер не стартует. Нет таблицы заданий (образ выложен до migrate) —
  // воркер простаивает с одним предупреждением. Маршруты приёма и чтения — отдельный слой, он берёт app.focusImport.
  if (db) {
    const focusImport = createFocusImport({
      db, isReadOnly, log: app.log, now: deps.now,
      config: { ...config.focusImport, readOnlyFile: config.dbGateway?.readOnlyFile || '' },
      kcAdmin, orgs, sessions, issuer: o.issuer || null, // задания сотрудников со входом СУ-10: допуск и ответ СУ-10 перед применением
      ...deps.focusImport,
    })
    if (focusImport.gate.enabled && !focusImport.gate.file) {
      app.log.warn({ reason: 'no_file_configured' }, 'focus import: флаг включён, но не задан путь к файлу границы выпуска (OSP_DB_READONLY_FILE или OSP_FOCUS_CAPABILITIES_FILE): приём и воркер выключены')
    }
    focusImport.start()
    // До закрытия базы: начатое применение дорабатывает, новые задания не берутся.
    app.addHook('preClose', async () => { await focusImport.stop() })
    app.decorate('focusImport', focusImport)
  }
  if (mailOutbox) app.decorate('mailOutbox', mailOutbox)

  // Внешние API «Тендеры» и «Заявки на ДС» — служебный ключ в шлюзе и маршрутах файлов (src/lib/serviceApi.js); только своя база.
  const serviceApi = gatewayOn ? createServiceApi({ apiKeys, limiters }) : null
  // Заявки на ДС, созданные клиентским ключом (src/lib/dcRequestsCreate.js): запись — своей базой, файлы сверяются с тем же хранилищем.
  const dcRequestsCreate = gatewayOn && db ? createDcRequestsCreate({ db, isReadOnly }) : null
  // Номера договоров подряда: следующий по счётчику и «не занят ли» перед записью (src/lib/contractNumbers.js); только своя база.
  const contractNumbers = deps.contractNumbers || (gatewayOn && db ? createContractNumbers({ db }) : null)
  const ctx = { signup, signupAdmin, pow, config, getS3, getAnthropic, getServiceClient, limiters, db,
    verifyUserToken, allow: deps.allow || ALLOW, mint, beforeGateway, gatewayOn, isReadOnly, loadStatus,
    principal, authService, sessions, isSuperadmin, apiKeys, coverThumbs: deps.coverThumbs, coverThumbWaitMs: deps.coverThumbWaitMs,
    oidc, identity, accessSync, orgs, orgAdmin, sectionRights, security, sectionMap: deps.sectionMap, contractorAllow: deps.contractorAllow, protectedColumns: deps.protectedColumns,
    signal: signalCtx, estimat: estimatCtx, serviceApi, dcRequestsCreate, contractNumbers }
  registerAuth(app, ctx)
  registerOidc(app, ctx)
  registerIdentityAdmin(app, ctx)
  registerOrgAdmin(app, ctx)
  registerSignal(app, ctx)
  registerEstimat(app, ctx)
  registerEstimatLive(app, { estimat: estimatCtx, isReadOnly, now: deps.now })
  registerEstimatRelease(app, { estimat: estimatCtx, db: estimatDb, isReadOnly, now: deps.now })
  registerEstimatPublication(app, { estimat: estimatCtx, db: estimatDb, isReadOnly, legacyPortal: !gatewayOn })
  registerEstimatIntegration(app, { estimat: estimatCtx, identity, issuer: o.issuer, publicOrigin: config.auth?.publicOrigin,
    apiKeys, limiters, isReadOnly, newPortal: Boolean(estimatDb) })
  registerSignup(app, ctx)
  registerDbGateway(app, ctx)
  registerS3Presign(app, ctx)
  registerDcRequestsCreate(app, ctx)
  registerBidFiles(app, ctx)
  registerAiAssist(app, ctx)
  registerRates(app, ctx)
  registerDocReview(app, { config, db, limiters, apiKeys, getS3, options: deps.docReview, now: deps.now, isReadOnly })
  // «.md» к PDF заявки ДП/ДС на портале: своя база нового портала; на прежнем маршруты отвечают 503.
  registerDocCheckMd(app, { config, db: estimatDb, getS3, isReadOnly, options: deps.docCheckMd })
  // Следующий номер договора подряда для подстановки в форму; на прежнем портале — 503 (номер считает страница).
  registerContractNumbers(app, { contractNumbers, sectionRights })
  // «ИИ-анализ» заявки ДП/ДС — окно карточки (методы ключа регистрирует registerDocReview); выключен без OSP_DOC_CHECK_AI=1.
  registerDocCheckAi(app, { config, db: estimatDb, getS3, isReadOnly, options: deps.docCheckAi })
  // Только новый портал (своя база и шлюз): так же фильтруется утверждённый список (OPEN_ROUTES.newPortalOnly выше).
  if (estimatDb) {
    registerCounterparties(app, { db: estimatDb, apiKeys, limiters })
    // Приём XLSX и ход задания (при своей базе app.focusImport есть всегда; приём включается флагом и границей выпуска).
    registerCounterpartiesImports(app, { db: estimatDb, apiKeys, limiters, isReadOnly, now: deps.now, options: deps.counterpartiesImports })
  }
  // «Контур.Фокус» в карточке контрагента (этап 3): внутренние маршруты сотрудников — регистрируются всегда, чтобы попасть в снимок прав; без своей базы и
  // шлюза (старый портал) и без схемы отвечают 503 OSP_FOCUS_UNAVAILABLE. Приём файла — только при OSP_FOCUS_USER_IMPORT=1 (вместе с OSP_FOCUS_IMPORT=1 и
  // закреплённой границей выпуска); служебный канал допуска СУ-10 (Admin API и правила организаций) нужен воркеру для заданий сотрудников из СУ-10.
  if (config.focusImport?.userImport && !config.focusImport?.enabled) {
    app.log.warn({ reason: 'flag_off' }, 'focus import: OSP_FOCUS_USER_IMPORT=1 действует только вместе с OSP_FOCUS_IMPORT=1: приём файлов сотрудников выключен')
  }
  // Готовность служебного канала СУ-10 — по живой пробе Admin API (шаг user_access), а не по наличию настроек: неверный секрет или нет права
  // view-users дают «не готов» (приём — 503 OSP_SSO_CHECK_UNAVAILABLE до тела). Первая проба — при запуске, дальше раз в несколько минут.
  // Нужна только при включённом приёме сотрудников: иначе к СУ-10 лишний раз не обращаемся.
  const ssoReadiness = config.focusImport?.userImport === true && kcAdmin && o.issuer && orgs
    ? createSsoCheckReadiness({ kcAdmin, log: app.log, ...deps.ssoReadiness }) : null
  if (ssoReadiness) app.addHook('onReady', async () => ssoReadiness.start())
  registerCounterpartyFocus(app, {
    db: estimatDb, sectionRights, sessions, limiters, isReadOnly, now: deps.now, userImport: config.focusImport?.userImport === true,
    ssoCheckReady: ssoReadiness ? () => ssoReadiness.ready() : false, options: deps.counterpartyFocus,
  })
  registerApiKeys(app, ctx)
  registerCovers(app, ctx)
  return app
}
