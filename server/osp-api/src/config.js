import { LARIX_DEFAULT_URL, LARIX_DEFAULTS, larixBaseUrl } from './lib/larixClient.js'
import { LARIX_TARGETS } from './lib/larixSync.js'
import { SIGNAL_DEFAULT_URL, SIGNAL_DEFAULT_SCOPES, signalBaseUrl } from './lib/signalClient.js'
import { buildSignalUrl, parseSignalUrl, parseUrlFormats, validateUrlTemplate } from './lib/signalMatch.js'
import { SIGNAL_SYNC_DEFAULTS } from './lib/signalSync.js'
import { ESTIMAT_DEFAULT_URL, ESTIMAT_TOKEN_RE, estimatBaseUrl } from './lib/estimatClient.js'

// Настройки osp-api — только из окружения (на VPS — файл EnvironmentFile службы, права 600).
// Значения секретов никуда не выводятся: /api/health отдаёт лишь «задано / не задано».

// Зависимости, которые проверяет /api/ready. Обязательные (OSP_API_REQUIRE) должны ответить «ok»,
// «не настроено» у обязательной — тоже отказ. По умолчанию — все три: без них не работают маршруты
// браузера. Сузить можно только явно (например, supabase,s3 — если Anthropic недоступен с сервера;
// тогда ospApiAi не включать). Опечатка или список без supabase — служба не запускается.
export const READY_PARTS = ['supabase', 's3', 'anthropic']
// Проверяются, только если настроены: своё подключение к базе (db) и секрет подписи токенов (token).
// Настроенная и не ответившая — отказ готовности и без OSP_API_REQUIRE; в списке обязательных —
// «не настроено» тоже отказ.
export const READY_OPTIONAL = ['db', 'token', 'gateway', 'auth']
// Свой вход (AUTH_MODE both | own | keycloak): без пароля-канарейки, базы и шлюза данных он не работает — эти проверки
// обязательны всегда. В режимах own и keycloak Supabase не нужен вовсе: из обязательных он убирается.
//   own      — учётки и пароли в базе Яндекса (вход «через Яндекс»);
//   keycloak — единый вход СУ-10 (auth.su10.ru, OIDC): пароли ведёт Keycloak, учётки и права — по-прежнему здесь.
// Переключение own ⇄ keycloak — строкой окружения и перезапуском (scripts/deploy-server.sh auth-mode).
export const AUTH_MODES = ['supabase', 'both', 'own', 'keycloak']
const OWN_AUTH_REQUIRED = ['auth', 'db', 'gateway']
// Режимы, где кто вошёл — только своя сессия (cookie), без Supabase.
export const isSessionMode = (mode) => mode === 'own' || mode === 'keycloak'

export function parseRequired(raw, authMode = 'supabase') {
  const names = String(raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const known = [...READY_PARTS, ...READY_OPTIONAL]
  const unknown = names.filter((n) => !known.includes(n))
  if (unknown.length) {
    throw new Error(`OSP_API_REQUIRE: неизвестные зависимости ${unknown.join(', ')} (допустимы ${known.join(', ')})`)
  }
  let chosen = names.length ? names : [...READY_PARTS]
  if (isSessionMode(authMode)) chosen = [...chosen.filter((n) => n !== 'supabase'), ...OWN_AUTH_REQUIRED]
  else if (!chosen.includes('supabase')) throw new Error('OSP_API_REQUIRE: supabase обязателен — без него не работает ни один маршрут')
  if (authMode === 'both') chosen = [...chosen, ...OWN_AUTH_REQUIRED]
  return known.filter((n) => chosen.includes(n))
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Адрес портала для проверки источника запроса (Origin): https://…, для разработки — http://localhost:порт.
export function parseOrigin(raw) {
  const v = String(raw || '').trim()
  if (!v) return ''
  let u
  try { u = new URL(v) } catch { throw new Error('OSP_PUBLIC_ORIGIN: не адрес') }
  const local = u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)
  if ((u.protocol !== 'https:' && !local) || u.pathname !== '/' || u.search || u.hash || u.username) {
    throw new Error('OSP_PUBLIC_ORIGIN: только адрес портала вида https://tender.su10.ru, без пути')
  }
  return u.origin
}

function parseAuthMode(raw) {
  const v = String(raw || 'supabase').trim()
  if (!AUTH_MODES.includes(v)) throw new Error(`AUTH_MODE: ${v} — допустимы ${AUTH_MODES.join(', ')}`)
  return v
}

function parsePilot(raw) {
  const ids = String(raw || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  const bad = ids.filter((id) => !UUID.test(id))
  if (bad.length) throw new Error('OSP_AUTH_PILOT_IDS: только идентификаторы пользователей (uuid) через запятую')
  return ids
}

function parseDays(raw, fallback, name) {
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0 || n > 365) throw new Error(`${name}: число дней от 1 до 365`)
  return n
}

// Доверие к X-Forwarded-For: только 'peer' — непосредственному соседу (своему прокси). Верно лишь там, где до
// osp-api не достаёт никто, кроме него: на corp — внутренняя сеть проекта (osp-web), на VPS — 127.0.0.1. Прокси
// обязан перезаписывать X-Forwarded-For одним адресом клиента. Число хопов Fastify 5 не принимает.
function parseTrustProxy(raw) {
  const v = String(raw || '').trim()
  if (v === '' || v === 'peer') return v
  throw new Error('OSP_TRUST_PROXY: допустимо только peer (или пусто)')
}

// Замок между сайтом и API (сервер corp): osp-api в общей сети сервера, и без замка до него достал бы любой соседний
// контейнер. OSP_WEB_GATE=1 — без верного жетона X-OSP-Web (его ставит osp-web) ответ 403; изнутри контейнера (loopback,
// без X-Forwarded-For) — пропуск: проверка живости, deploy.sh auth-config, ready. Жетон — секрет (OSP_WEB_TOKEN).
export const WEB_TOKEN_RE = /^[A-Za-z0-9]{32,128}$/
export function parseWebGate(env) {
  const enabled = env.OSP_WEB_GATE === '1'
  const token = String(env.OSP_WEB_TOKEN || '')
  if (env.OSP_WEB_GATE && !['0', '1'].includes(env.OSP_WEB_GATE)) throw new Error('OSP_WEB_GATE: 1 или 0')
  if (enabled && !WEB_TOKEN_RE.test(token)) {
    throw new Error('OSP_WEB_GATE=1: OSP_WEB_TOKEN не задан или негоден (латиница и цифры, 32–128 знаков; scripts/deploy-server.sh web-token-init)')
  }
  return { enabled, token: enabled ? token : '' }
}

// Вход через Keycloak su10 (AUTH_MODE=keycloak). Значения проверяются всегда, когда заданы (переключение в own их не
// стирает — и обратно в keycloak они должны остаться годными); обязательны — только в режиме keycloak (checkOwnAuthConfig).
export const OIDC_CALLBACK_PATH = '/api/auth/oidc/callback'
const SECONDS = (raw, fallback, min, max, name) => {
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name}: целое число секунд от ${min} до ${max}`)
  return n
}
function httpsUrl(raw, name) {
  let u
  try { u = new URL(raw) } catch { throw new Error(`${name}: не адрес`) }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) {
    throw new Error(`${name}: только https://…, без логина, строки запроса и фрагмента`)
  }
  return u
}
export function parseOidc(env) {
  const str = (v) => String(v ?? '').trim()
  const oidc = {
    issuer: str(env.OIDC_ISSUER).replace(/\/+$/, ''),
    clientId: str(env.OIDC_CLIENT_ID),
    clientSecret: String(env.OIDC_CLIENT_SECRET || ''),
    redirectUri: str(env.OIDC_REDIRECT_URI),
    postLogoutRedirectUri: str(env.OIDC_POST_LOGOUT_REDIRECT_URI),
    scopes: str(env.OIDC_SCOPES) || 'openid email profile',
    linkByEmail: false,
    recheckSec: SECONDS(env.OIDC_RECHECK_SEC, 300, 60, 3600, 'OIDC_RECHECK_SEC'),
    activityWindowSec: SECONDS(env.OIDC_ACTIVITY_WINDOW_SEC, 1800, 300, 86400, 'OIDC_ACTIVITY_WINDOW_SEC'),
    maxOfflineSec: SECONDS(env.OIDC_MAX_OFFLINE_SEC, 3600, 0, 86400, 'OIDC_MAX_OFFLINE_SEC'),
    admin: null,
  }
  const link = str(env.OIDC_LINK_BY_EMAIL)
  if (!['', 'true', 'false'].includes(link)) throw new Error('OIDC_LINK_BY_EMAIL: true или false')
  oidc.linkByEmail = link === 'true'
  if (oidc.issuer) httpsUrl(oidc.issuer, 'OIDC_ISSUER')
  if (oidc.clientId && !/^[A-Za-z0-9._-]{1,100}$/.test(oidc.clientId)) throw new Error('OIDC_CLIENT_ID: латиница, цифры, «.», «_», «-»')
  if (!/^[A-Za-z0-9 _.:-]{6,200}$/.test(oidc.scopes) || !oidc.scopes.split(' ').includes('openid')) {
    throw new Error('OIDC_SCOPES: через пробел, с openid')
  }
  // Сверка группы — всё или ничего: половина настроек — ошибка, а не тихо выключенная сверка.
  const adminId = str(env.KC_ADMIN_CLIENT_ID)
  const adminSecret = String(env.KC_ADMIN_CLIENT_SECRET || '')
  if (Boolean(adminId) !== Boolean(adminSecret)) throw new Error('KC_ADMIN_CLIENT_ID и KC_ADMIN_CLIENT_SECRET: задайте оба или ни одного')
  if (adminId) {
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(adminId)) throw new Error('KC_ADMIN_CLIENT_ID: латиница, цифры, «.», «_», «-»')
    const group = str(env.KC_ACCESS_GROUP) || 'osp-access'
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(group)) throw new Error('KC_ACCESS_GROUP: латиница, цифры, «.», «_», «-»')
    oidc.admin = {
      clientId: adminId, clientSecret: adminSecret, group,
      syncIntervalSec: SECONDS(env.KC_ACCESS_SYNC_INTERVAL_SEC, 300, 60, 3600, 'KC_ACCESS_SYNC_INTERVAL_SEC'),
    }
  }
  return oidc
}

// Проверка настроек своего входа — до запуска: служба с неполными настройками не стартует.
export function checkOwnAuthConfig(config) {
  if (config.authMode === 'supabase' || !config.authMode) return
  const missing = []
  if (!config.auth?.keys) missing.push('OSP_AUTH_KEYS')
  if (!config.auth?.publicOrigin) missing.push('OSP_PUBLIC_ORIGIN')
  if (!config.db?.url) missing.push('OSP_DB_URL')
  if (!config.dbGateway?.upstream || !config.dbGateway?.secret || !config.dbGateway?.dbRole) missing.push('шлюз данных (OSP_PGRST_*)')
  if (config.authMode === 'keycloak') {
    const o = config.oidc || {}
    for (const [key, name] of [['issuer', 'OIDC_ISSUER'], ['clientId', 'OIDC_CLIENT_ID'], ['clientSecret', 'OIDC_CLIENT_SECRET'],
      ['redirectUri', 'OIDC_REDIRECT_URI'], ['postLogoutRedirectUri', 'OIDC_POST_LOGOUT_REDIRECT_URI']]) {
      if (!o[key]) missing.push(name)
    }
  }
  if (missing.length) throw new Error(`AUTH_MODE=${config.authMode}: не заданы ${missing.join(', ')}`)
  if (config.authMode === 'keycloak') checkOidcAddresses(config)
  if (config.authMode === 'both' && !(config.auth.pilotIds || []).length) {
    throw new Error('AUTH_MODE=both: свой вход — только пилоту, задайте OSP_AUTH_PILOT_IDS')
  }
}

// Адреса возврата из Keycloak — только сам портал: тот же источник, ровно свой путь, без строки запроса и фрагмента.
// Сравнение разобранных адресов, а не начала строки: «https://tender.su10.ru.evil/…» с началом совпало бы.
function checkOidcAddresses(config) {
  const origin = config.auth.publicOrigin
  if (!origin.startsWith('https://')) throw new Error('AUTH_MODE=keycloak: OSP_PUBLIC_ORIGIN — только https://')
  const redirect = httpsUrl(config.oidc.redirectUri, 'OIDC_REDIRECT_URI')
  if (redirect.origin !== origin || redirect.pathname !== OIDC_CALLBACK_PATH) {
    throw new Error(`OIDC_REDIRECT_URI: ровно ${origin}${OIDC_CALLBACK_PATH}`)
  }
  const after = httpsUrl(config.oidc.postLogoutRedirectUri, 'OIDC_POST_LOGOUT_REDIRECT_URI')
  if (after.origin !== origin) throw new Error(`OIDC_POST_LOGOUT_REDIRECT_URI: адрес портала ${origin}`)
}

// Загрузка договорных расценок из Larix.CPM (src/lib/larixSync.js). Выключена, пока не задано LARIX_SYNC=1:
// на прежнем сервере тот же код, и вторая загрузка в ту же базу не нужна. Включена, но настроена с
// ошибкой — служба не запускается (выкладка откатится), а не молчит без загрузки.
export function parseLarix(env, { dbUrl, supabaseUrl, supabaseServiceKey }) {
  const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean)
  const larix = {
    sync: env.LARIX_SYNC === '1',
    baseUrl: env.LARIX_BASE_URL || LARIX_DEFAULT_URL,
    username: env.LARIX_USERNAME || '',
    password: env.LARIX_PASSWORD || '',
    appCode: env.LARIX_APP_CODE || 'cpm',
    targets: list(env.LARIX_SYNC_TARGETS || 'db'),
    maxBytes: Number(env.LARIX_MAX_BYTES) || LARIX_DEFAULTS.maxBytes,
  }
  if (!larix.sync) return larix
  if (!larix.username || !larix.password) throw new Error('LARIX_SYNC=1: нужны LARIX_USERNAME и LARIX_PASSWORD')
  larixBaseUrl(larix.baseUrl)
  const unknown = larix.targets.filter((t) => !LARIX_TARGETS.includes(t))
  if (!larix.targets.length || unknown.length) {
    throw new Error(`LARIX_SYNC_TARGETS: допустимы ${LARIX_TARGETS.join(', ')} через запятую${unknown.length ? ` (неизвестно: ${unknown.join(', ')})` : ''}`)
  }
  if (larix.targets.includes('db') && !dbUrl) throw new Error('LARIX_SYNC_TARGETS=db: нужен OSP_DB_URL')
  if (larix.targets.includes('supabase') && !(supabaseUrl && supabaseServiceKey)) {
    throw new Error('LARIX_SYNC_TARGETS=supabase: нужны SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY')
  }
  return larix
}

// Сверка договоров с папками Signal (src/lib/signalSync.js, signalJobs.js, routes/signal.js). Выключена, пока не задано
// SIGNAL_SYNC=1: на прежнем сервере тот же код, а второй обход одного Signal и очередь в чужой базе не нужны. Включена, но
// настроена с ошибкой (В-8) — служба ЗАПУСКАЕТСЯ, а сверка выключена с причиной config_invalid: портал не должен падать из-за
// опечатки в настройке сверки. Имена неверных переменных — в config.signal.configErrors (журнал службы, вкладка «Signal» у
// администратора, /api/health = 'config_invalid'); значения нигде не выводятся. signal-cli и тесты, которым нужен отказ, просят
// parseSignal(env, { strict: true }) / loadConfig(env, { strictSignal: true }) — первая же ошибка бросается, как раньше.
// Подключение к Signal (SIGNAL_CLIENT_ID / SIGNAL_CLIENT_SECRET) необязательно: без него очередь и сверка по готовому снимку
// работают, обход и добавление корней — нет. Секреты — только здесь, в окружении службы; /api/health отдаёт лишь «настроено / нет».
const SIGNAL_DAY_MODES = ['full', 'known']
const SIGNAL_SCOPE_RE = /^[A-Za-z0-9:._-]{1,60}$/
const SIGNAL_HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/
// Синтетические идентификаторы для пробной сборки и разбора шаблона адреса (С-49): шаблон, которым портал строит ссылки,
// обязан разбираться тем же списком SIGNAL_URL_FORMATS, иначе подтверждённая человеком ссылка не распознается сверкой.
const PROBE_PROJECT = '00000000-0000-4000-8000-0000000000a1'
const PROBE_NODE = '00000000-0000-4000-8000-0000000000b2'
const PROBE_FOLDER = '00000000-0000-4000-8000-0000000000c3' // папка файла — для шаблона файла с {folderId}

// Не задано (или негодно при выключенной сверке) — undefined: значение по умолчанию подставляет сам модуль (клиент, обход, очередь).
function signalInt(raw, min, max, name, strict) {
  if (raw === undefined || String(raw).trim() === '') return undefined
  const n = Number(raw)
  if (Number.isSafeInteger(n) && n >= min && n <= max) return n
  if (strict) throw new Error(`${name}: целое число от ${min} до ${max}`)
  return undefined
}

// Загрузка файла заявки в Signal (src/lib/signalUpload.js, маршруты /api/signal/requests/:id/upload). Выключена, пока не задано
// SIGNAL_UPLOAD=1; работает только при включённой сверке (SIGNAL_SYNC=1). Ключ записи — отдельный (SIGNAL_WRITE_CLIENT_ID /
// SIGNAL_WRITE_CLIENT_SECRET, 4 scopes на создание), хосты подписанного адреса — SIGNAL_UPLOAD_HOSTS (обязательно), предел файла —
// SIGNAL_UPLOAD_MAX_BYTES (по умолчанию и не больше предела портала OSP_UPLOAD_MAX_BYTES). Неверная настройка выключает только
// загрузку (upload.issues — имена и тексты без значений), сверку не трогает и службу не роняет — даже при strict.
export const SIGNAL_UPLOAD_MIN_BYTES = 10
export function parseSignalUpload(env, { sync = false, portalMaxBytes = 100 * 1024 * 1024 } = {}) {
  const str = (v) => String(v ?? '').trim()
  const upload = {
    enabled: env.SIGNAL_UPLOAD === '1',
    clientId: str(env.SIGNAL_WRITE_CLIENT_ID),
    clientSecret: String(env.SIGNAL_WRITE_CLIENT_SECRET || ''),
    hosts: str(env.SIGNAL_UPLOAD_HOSTS).split(/[\s,;]+/).filter(Boolean).map((h) => h.toLowerCase()),
    maxBytes: portalMaxBytes,
    issues: [],
  }
  if (!upload.enabled) return upload
  const fail = (name, text) => { if (!upload.issues.some((i) => i.name === name)) upload.issues.push({ name, text }) }
  if (!sync) fail('SIGNAL_UPLOAD', 'загрузка работает только при SIGNAL_SYNC=1')
  if (!upload.clientId || !upload.clientSecret) fail('SIGNAL_WRITE_CLIENT_ID', 'задайте SIGNAL_WRITE_CLIENT_ID и SIGNAL_WRITE_CLIENT_SECRET')
  else if (!/^[\x21-\x7e]{1,200}$/.test(upload.clientId)) fail('SIGNAL_WRITE_CLIENT_ID', 'печатные знаки без пробелов')
  if (!upload.hosts.length) fail('SIGNAL_UPLOAD_HOSTS', 'нужны точные хосты подписанного адреса через запятую')
  else if (upload.hosts.some((h) => !SIGNAL_HOST_RE.test(h))) fail('SIGNAL_UPLOAD_HOSTS', 'только имена хостов через запятую')
  const raw = str(env.SIGNAL_UPLOAD_MAX_BYTES)
  if (raw) {
    const n = Number(raw)
    if (!Number.isSafeInteger(n) || n < SIGNAL_UPLOAD_MIN_BYTES || n > portalMaxBytes) {
      fail('SIGNAL_UPLOAD_MAX_BYTES', `целое число байт от ${SIGNAL_UPLOAD_MIN_BYTES} до предела портала OSP_UPLOAD_MAX_BYTES`)
    } else upload.maxBytes = n
  }
  return upload
}

export function parseSignal(env, { strict = false, portalMaxBytes } = {}) {
  const str = (v) => String(v ?? '').trim()
  const words = (v) => str(v).split(/[\s,;]+/).filter(Boolean)
  const sync = env.SIGNAL_SYNC === '1'
  const formats = parseUrlFormats(env.SIGNAL_URL_FORMATS)
  // Ошибки настройки: { name, text } — имя переменной и фиксированный текст без значений.
  const issues = []
  const fail = (name, text) => {
    if (strict) throw new Error(text.startsWith(name) ? text : `${name}: ${text}`)
    if (!issues.some((i) => i.name === name)) issues.push({ name, text })
  }
  const int = (name, min, max) => {
    try { return signalInt(env[name], min, max, name, sync) } catch (err) { fail(name, err.message); return undefined }
  }
  const scopes = words(env.SIGNAL_SCOPES)
  const signal = {
    sync,
    baseUrl: str(env.SIGNAL_BASE_URL) || SIGNAL_DEFAULT_URL,
    hosts: words(env.SIGNAL_HOSTS).map((h) => h.toLowerCase()),
    clientId: str(env.SIGNAL_CLIENT_ID),
    clientSecret: String(env.SIGNAL_CLIENT_SECRET || ''),
    scopes: scopes.length ? scopes : [...SIGNAL_DEFAULT_SCOPES],
    urlFormats: formats.formats,
    uiFolderUrl: str(env.SIGNAL_UI_FOLDER_URL),
    uiFileUrl: str(env.SIGNAL_UI_FILE_URL),
    dayMode: str(env.SIGNAL_DAY_MODE) || 'full',
    tickMs: int('SIGNAL_TICK_MS', 10_000, 3_600_000),
    jobsTickMs: int('SIGNAL_JOBS_TICK_MS', 1_000, 600_000),
    timeoutMs: int('SIGNAL_TIMEOUT_MS', 1_000, 300_000),
    maxBytes: int('SIGNAL_MAX_BYTES', 1024 * 1024, 256 * 1024 * 1024),
    runBudgetMs: int('SIGNAL_RUN_BUDGET_MS', 60_000, 6 * 3_600_000),
    // Бюджет одного корня (≤ бюджета прогона) и пределы обхода: передаются клиенту и обходу как есть (TODO(G1) — SIGNAL_PAGE_END).
    rootBudgetMs: int('SIGNAL_ROOT_BUDGET_MS', 60_000, 6 * 3_600_000),
    // Страница — последняя только если пустая (empty, по умолчанию) или и если короче запрошенной (short); прочее — empty.
    pageEnd: str(env.SIGNAL_PAGE_END).toLowerCase() === 'short' ? 'short' : 'empty',
    retryAfterMinMs: int('SIGNAL_RETRY_AFTER_MIN_MS', 0, 60_000),
    retryAfterMaxMs: int('SIGNAL_RETRY_AFTER_MAX_MS', 1_000, 600_000),
    // Запросов удалённых элементов на прогон; 0 — адресный запрос выключен.
    deletedLookupLimit: int('SIGNAL_DELETED_LOOKUP_LIMIT', 0, 10_000),
    // «Данные устарели» (В-7): порог в рабочее время (пн–пт 08:00–20:00 по Москве) и вне его, в часах.
    staleWorkHours: int('SIGNAL_STALE_WORK_HOURS', 1, 720),
    staleOffHours: int('SIGNAL_STALE_OFF_HOURS', 1, 720),
    configErrors: [],
    configIssues: [],
    upload: parseSignalUpload(env, { sync, portalMaxBytes }),
  }
  if (!sync) return signal
  try { signalBaseUrl(signal.baseUrl, { hosts: signal.hosts }) } catch (err) { fail('SIGNAL_BASE_URL', err.message) }
  if (signal.hosts.some((h) => !SIGNAL_HOST_RE.test(h))) fail('SIGNAL_HOSTS', 'только имена хостов через запятую')
  if (Boolean(signal.clientId) !== Boolean(signal.clientSecret)) fail('SIGNAL_CLIENT_ID', 'SIGNAL_CLIENT_ID и SIGNAL_CLIENT_SECRET: задайте оба или ни одного')
  if (signal.clientId && !/^[\x21-\x7e]{1,200}$/.test(signal.clientId)) fail('SIGNAL_CLIENT_ID', 'печатные знаки без пробелов')
  if (signal.scopes.some((s) => !SIGNAL_SCOPE_RE.test(s))) fail('SIGNAL_SCOPES', 'права через пробел, например project:list')
  if (formats.errors.length) {
    const e = formats.errors[0]
    fail('SIGNAL_URL_FORMATS', `шаблон № ${e.index + 1} не годится (${e.reason}); нужен вид https://хост/путь/{projectId}/…/{folderId}, шаблоны через «;»`)
  }
  if (!SIGNAL_DAY_MODES.includes(signal.dayMode)) fail('SIGNAL_DAY_MODE', `допустимы ${SIGNAL_DAY_MODES.join(', ')}`)
  for (const [name, value, kind] of [['SIGNAL_UI_FOLDER_URL', signal.uiFolderUrl, 'folder'], ['SIGNAL_UI_FILE_URL', signal.uiFileUrl, 'item']]) {
    if (!value) continue
    const t = validateUrlTemplate(value)
    if (!t.ok || t.kind !== kind) {
      fail(name, kind === 'folder'
        ? 'нужен шаблон адреса папки с {projectId} и {folderId} (https, без порта и учётки)'
        : 'нужен шаблон адреса файла с {projectId} и {itemId}, при необходимости и {folderId} — папкой файла (https, без порта и учётки)')
      continue
    }
    // С-49: ссылку, собранную по этому шаблону, должен разбирать SIGNAL_URL_FORMATS (тот же узел, тот же вид).
    const built = buildSignalUrl(value, { projectId: PROBE_PROJECT, nodeId: PROBE_NODE, kind, folderId: PROBE_FOLDER })
    const back = built ? parseSignalUrl(built, formats.formats) : null
    if (!back?.ok || back.kind !== kind || back.projectId !== PROBE_PROJECT || back.nodeId !== PROBE_NODE) {
      fail(name, 'адрес по этому шаблону не разбирается списком SIGNAL_URL_FORMATS — добавьте тот же шаблон в SIGNAL_URL_FORMATS')
    }
  }
  // Предельные ожидания и бюджеты согласованы между собой.
  const retryMin = signal.retryAfterMinMs ?? 1_000
  const retryMax = signal.retryAfterMaxMs ?? 120_000
  if (retryMin > retryMax) fail('SIGNAL_RETRY_AFTER_MIN_MS', 'не больше SIGNAL_RETRY_AFTER_MAX_MS')
  const runBudget = signal.runBudgetMs ?? SIGNAL_SYNC_DEFAULTS.runBudgetMs
  if (signal.rootBudgetMs !== undefined && signal.rootBudgetMs > runBudget) fail('SIGNAL_ROOT_BUDGET_MS', 'не больше SIGNAL_RUN_BUDGET_MS')
  else if (signal.rootBudgetMs === undefined && SIGNAL_SYNC_DEFAULTS.rootBudgetMs > runBudget) signal.rootBudgetMs = runBudget
  signal.configIssues = issues
  signal.configErrors = issues.map((i) => i.name)
  return signal
}

// EstiMat: исторические настройки CLI разбираем с прежним контрактом, а служба использует только новый runtime.
// В службе ESTIMAT_LIVE=1 включает обнаружение; при выключенном live с корректным ключом доступна привязка администратору.
// Ошибки runtimeConfigErrors — имена переменных без значений. Ошибки CLI (configErrors/configIssues) оставлены прежними;
// parseEstimat(..., { strict: true }) бросает только ошибку настройки CLI. ESTIMAT_SYNC не запускает обход в службе.
// Ключ ESTIMAT_TOKEN служебного инженера-сметчика EstiMat хранится только в окружении.
export const ESTIMAT_VOR_DETAIL_MODES = ['auto', 'off']
export const ESTIMAT_LIVE_DEFAULTS = Object.freeze({
  contentMaxBytes: 32 * 1024 * 1024,
  liveIntervalSec: 300,
  ratePerMinute: 45,
  // Книга ВОР EstiMat (getVorBook) для выпуска: срок HTTP-стадии и предел тела (= пределу заполненного ВОР, FILL_MAX_BYTES).
  bookTimeoutMs: 45_000,
  bookMaxBytes: 30 * 1024 * 1024,
})
// Допустимые границы настроек книги ВОР: [min, max].
export const ESTIMAT_BOOK_LIMITS = Object.freeze({
  timeoutMs: Object.freeze([10_000, 120_000]),
  maxBytes: Object.freeze([1024 * 1024, 30 * 1024 * 1024]),
})
const ESTIMAT_HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/
export function parseEstimat(env, { strict = false } = {}) {
  const str = (v) => String(v ?? '').trim()
  const words = (v) => str(v).split(/[\s,;]+/).filter(Boolean)
  const sync = env.ESTIMAT_SYNC === '1'
  const issues = []
  const fail = (name, text) => {
    if (strict) throw new Error(`${name}: ${text}`)
    if (!issues.some((i) => i.name === name)) issues.push({ name, text })
  }
  // Как у Signal: не задано — undefined; негодное при выключенной возможности — тоже undefined (без ошибки).
  const int = (name, min, max) => {
    const raw = str(env[name])
    if (!raw) return undefined
    const n = Number(raw)
    if (Number.isSafeInteger(n) && n >= min && n <= max) return n
    if (sync) fail(name, `целое число от ${min} до ${max}`)
    return undefined
  }
  const estimat = {
    sync,
    baseUrl: str(env.ESTIMAT_BASE_URL) || ESTIMAT_DEFAULT_URL,
    hosts: words(env.ESTIMAT_HOSTS).map((h) => h.toLowerCase()),
    token: str(env.ESTIMAT_TOKEN),
    vorDetail: str(env.ESTIMAT_VOR_DETAIL).toLowerCase() || 'auto',
    tickMs: int('ESTIMAT_TICK_MS', 10_000, 3_600_000),
    intervalMin: int('ESTIMAT_INTERVAL_MIN', 5, 1_440),
    fullDays: int('ESTIMAT_FULL_DAYS', 1, 90),
    timeoutMs: int('ESTIMAT_TIMEOUT_MS', 1_000, 300_000),
    maxBytes: int('ESTIMAT_MAX_BYTES', 1024 * 1024, 256 * 1024 * 1024),
    ratePerMinute: int('ESTIMAT_RATE_PER_MIN', 1, 300),
    configErrors: [],
    configIssues: [],
  }
  // Новый runtime отделён от legacy-параметров CLI: даже ESTIMAT_SYNC=1 не включает обход.
  // Ошибки настройки не мешают запустить портал или выключить привязку объекта без ключа.
  const runtimeErrors = []
  const runtimeFail = (name) => { if (!runtimeErrors.includes(name)) runtimeErrors.push(name) }
  const flag = (name) => {
    const raw = str(env[name])
    if (raw && raw !== '0' && raw !== '1') runtimeFail(name)
    return raw === '1'
  }
  const runtimeInt = (name, min, max, fallback) => {
    const raw = str(env[name])
    if (!raw) return fallback
    const n = Number(raw)
    if (/^\d+$/.test(raw) && Number.isSafeInteger(n) && n >= min && n <= max) return n
    runtimeFail(name)
    return fallback
  }
  estimat.live = flag('ESTIMAT_LIVE')
  estimat.inbound = flag('ESTIMAT_INBOUND')
  estimat.contentMaxBytes = runtimeInt('ESTIMAT_CONTENT_MAX_BYTES', 32 * 1024 * 1024, 64 * 1024 * 1024, ESTIMAT_LIVE_DEFAULTS.contentMaxBytes)
  estimat.liveIntervalSec = runtimeInt('ESTIMAT_LIVE_INTERVAL_SEC', 60, 1800, ESTIMAT_LIVE_DEFAULTS.liveIntervalSec)
  estimat.liveRatePerMinute = runtimeInt('ESTIMAT_LIVE_RATE_PER_MIN', 1, 60, ESTIMAT_LIVE_DEFAULTS.ratePerMinute)
  estimat.bookTimeoutMs = runtimeInt('ESTIMAT_BOOK_TIMEOUT_MS', ...ESTIMAT_BOOK_LIMITS.timeoutMs, ESTIMAT_LIVE_DEFAULTS.bookTimeoutMs)
  estimat.bookMaxBytes = runtimeInt('ESTIMAT_BOOK_MAX_BYTES', ...ESTIMAT_BOOK_LIMITS.maxBytes, ESTIMAT_LIVE_DEFAULTS.bookMaxBytes)
  if (estimat.live || estimat.inbound || estimat.token) {
    try { estimatBaseUrl(estimat.baseUrl, { hosts: estimat.hosts }) } catch { runtimeFail('ESTIMAT_BASE_URL') }
    if (estimat.hosts.some((h) => !ESTIMAT_HOST_RE.test(h))) runtimeFail('ESTIMAT_HOSTS')
    if (estimat.token && (!ESTIMAT_TOKEN_RE.test(estimat.token) || /^["']|["']$/.test(estimat.token))) runtimeFail('ESTIMAT_TOKEN')
    // Предел обычных ответов и таймаут — прежние настройки, теперь проверяем и для админского подключения.
    for (const [name, min, max] of [['ESTIMAT_TIMEOUT_MS', 1000, 300_000], ['ESTIMAT_MAX_BYTES', 1024 * 1024, 256 * 1024 * 1024]]) {
      if (str(env[name])) runtimeInt(name, min, max, undefined)
    }
  }
  estimat.runtimeConfigErrors = runtimeErrors
  if (!sync) return estimat
  try { estimatBaseUrl(estimat.baseUrl, { hosts: estimat.hosts }) } catch (err) { fail('ESTIMAT_BASE_URL', err.message.replace(/^ESTIMAT_BASE_URL: /, '')) }
  if (estimat.hosts.some((h) => !ESTIMAT_HOST_RE.test(h))) fail('ESTIMAT_HOSTS', 'только имена хостов через запятую')
  if (!estimat.token) fail('ESTIMAT_TOKEN', 'задайте ключ служебного инженера-сметчика EstiMat')
  else if (!ESTIMAT_TOKEN_RE.test(estimat.token) || /^["']|["']$/.test(estimat.token)) {
    fail('ESTIMAT_TOKEN', 'печатные знаки без пробелов и кавычек-обёрток, от 16 до 512')
  }
  if (!ESTIMAT_VOR_DETAIL_MODES.includes(estimat.vorDetail)) fail('ESTIMAT_VOR_DETAIL', `допустимы ${ESTIMAT_VOR_DETAIL_MODES.join(', ')}`)
  estimat.configIssues = issues
  estimat.configErrors = issues.map((i) => i.name)
  return estimat
}

// Включена, но без базы или хранилища — служба не запускается (выкладка откатится), а не молчит без загрузки.
// Безопасность доступа (11.11.2026): проверка прав разделов в шлюзе, ключи API, пределы загрузки файлов.
//   OSP_DB_SECTIONS_WRITE — запись через шлюз: enforce (по умолчанию) | log (аварийно: пропускать и писать в журнал);
//   OSP_DB_SECTIONS_READ_REFERENCE — чтение справочников: log (по умолчанию первую неделю) | enforce. Чувствительное
//     чтение проверяется всегда (src/data/db-sections.json, «read»: «sensitive»);
//   OSP_API_KEYS_SOURCE — db (по умолчанию: ключи только из базы, нет базы — 503) | env (до миграции 20261111);
//   OSP_UPLOAD_MAX_BYTES / OSP_UPLOAD_MAX_BYTES_RD — предел файла сотрудника и файла РД / ВОР.
const SECTION_MODES = ['enforce', 'log']
function pickMode(raw, fallback, name, allowed) {
  const v = String(raw ?? '').trim() || fallback
  if (!allowed.includes(v)) throw new Error(`${name}: ${v} — допустимы ${allowed.join(', ')}`)
  return v
}
function parseBytes(raw, fallback, name) {
  if (raw === undefined || String(raw).trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isSafeInteger(n) || n < 1024 * 1024 || n > 5 * 1024 ** 3) throw new Error(`${name}: целое число байт от 1 МБ до 5 ГБ`)
  return n
}
export function parseSecurity(env) {
  return {
    dbSectionsWrite: pickMode(env.OSP_DB_SECTIONS_WRITE, 'enforce', 'OSP_DB_SECTIONS_WRITE', SECTION_MODES),
    dbSectionsReadReference: pickMode(env.OSP_DB_SECTIONS_READ_REFERENCE, 'log', 'OSP_DB_SECTIONS_READ_REFERENCE', SECTION_MODES),
    apiKeysSource: pickMode(env.OSP_API_KEYS_SOURCE, 'db', 'OSP_API_KEYS_SOURCE', ['db', 'env']),
    uploadMaxBytes: parseBytes(env.OSP_UPLOAD_MAX_BYTES, 100 * 1024 * 1024, 'OSP_UPLOAD_MAX_BYTES'),
    uploadMaxBytesRd: parseBytes(env.OSP_UPLOAD_MAX_BYTES_RD, 300 * 1024 * 1024, 'OSP_UPLOAD_MAX_BYTES_RD'),
  }
}

// Выгрузка заявок ДП/ДС для программы на ПК (ТЗ «API выгрузки заявок ДП/ДС», п. 7.7): OSP_DOC_REVIEW=1 включает методы
// /api/doc-review/v1/*. Значения — пусто, 0 (выключено, по умолчанию) и 1, как у ESTIMAT_LIVE; другое значение — ошибка
// запуска: опечатка не должна молча оставить выгрузку выключенной или включённой. Маршруты регистрируются всегда (снимок
// прав не зависит от настроек): при выключенной выгрузке они отвечают 503 OSP_UNAVAILABLE. Нужны своя база Яндекса и ключ
// портала с разделом doc_review; без базы ответ тоже 503.
// OSP_DOC_REVIEW_MAX_ITEMS — предел размера индекса (заявки и записи реестра в охвате), по умолчанию 20 000 (ТЗ, п. 4.2): индекс
// собирается в памяти службы целиком (20 000 элементов ≈ 400–450 МБ кучи при потолке контейнера 1024 МБ). Сверх предела сборка не
// начинается, метод /index отвечает 503 OSP_UNAVAILABLE, в журнале службы — число элементов и предел. Целое от 1; иное — ошибка запуска.
export const DOC_REVIEW_MAX_ITEMS = 20_000
export function parseDocReview(env) {
  const raw = String(env.OSP_DOC_REVIEW ?? '').trim()
  if (raw && raw !== '0' && raw !== '1') throw new Error('OSP_DOC_REVIEW: допустимы 0 или 1')
  const max = String(env.OSP_DOC_REVIEW_MAX_ITEMS ?? '').trim()
  if (max && !/^[1-9]\d{0,8}$/.test(max)) throw new Error('OSP_DOC_REVIEW_MAX_ITEMS: целое число от 1 (по умолчанию 20000)')
  return { enabled: raw === '1', maxIndexItems: max ? Number(max) : DOC_REVIEW_MAX_ITEMS }
}

// «ИИ-анализ» заявки ДП/ДС (src/routes/docCheckAi.js и методы ключа выгрузки /analysis/*, docs/DOC_CHECK_AI.md). По умолчанию выключен:
// все его методы отвечают 503.
export function parseDocCheckAi(env) {
  const raw = String(env.OSP_DOC_CHECK_AI ?? '').trim()
  if (raw && raw !== '0' && raw !== '1') throw new Error('OSP_DOC_CHECK_AI: допустимы 0 или 1')
  return { enabled: raw === '1' }
}

// Импорт выгрузок «Контур.Фокус» (этап 2): очередь заданий и воркер внутри службы (src/lib/focusImportWorker.js). По умолчанию выключен.
// Приём и воркер работают, только если и флаг включён, и граница выпуска закрепляет защиту колонок (файл required-capabilities рядом с
// OSP_DB_READONLY_FILE, src/lib/focusImportGate.js). OSP_FOCUS_CAPABILITIES_FILE — путь к этому файлу, когда OSP_DB_READONLY_FILE не задан
// (разработка, тесты); если заданы оба, берётся путь рядом с OSP_DB_READONLY_FILE. Нужна своя база (OSP_DB_URL).
// Флаг читается при запуске службы (перезапуск: deploy.sh api-restart); файл границы — при каждой постановке и захвате.
// OSP_FOCUS_USER_IMPORT (этап 3) — отдельный переключатель приёма файлов от сотрудников портала (POST /api/counterparty-focus/imports,
// src/routes/counterpartyFocus.js); по умолчанию выключен и действует только вместе с OSP_FOCUS_IMPORT=1 и закреплённой границей выпуска.
// Порядок включения — deploy/docker/README.md: сначала OSP_FOCUS_IMPORT (приём ключей API), затем OSP_FOCUS_USER_IMPORT.
export function parseFocusImport(env) {
  const flag = (name) => {
    const raw = String(env[name] ?? '').trim()
    if (raw && raw !== '0' && raw !== '1') throw new Error(`${name}: допустимы 0 или 1`)
    if (raw === '1' && !env.OSP_DB_URL) throw new Error(`${name}=1: нужен OSP_DB_URL`)
    return raw === '1'
  }
  return { enabled: flag('OSP_FOCUS_IMPORT'), userImport: flag('OSP_FOCUS_USER_IMPORT'), capabilitiesFile: String(env.OSP_FOCUS_CAPABILITIES_FILE ?? '').trim() }
}

export function parseSupplyImport(env) {
  if (env.OSP_SUPPLY_IMPORT !== '1') return false
  if (!env.OSP_DB_URL) throw new Error('OSP_SUPPLY_IMPORT=1: нужен OSP_DB_URL')
  if (!(env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY)) {
    throw new Error('OSP_SUPPLY_IMPORT=1: нужно хранилище (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY)')
  }
  return true
}

export function loadConfig(env = process.env, { strictSignal = false, strictEstimat = false } = {}) {
  const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean)
  const security = parseSecurity(env)
  return {
    host: env.HOST || '127.0.0.1',
    port: Number(env.PORT) || 8787,
    supabaseUrl: env.SUPABASE_URL || '',
    supabaseAnonKey: env.SUPABASE_ANON_KEY || '',
    supabaseServiceKey: env.SUPABASE_SERVICE_ROLE_KEY || '',
    // Секрет подписи токенов Supabase Auth. Задан — вход проверяется на сервере (src/lib/token.js),
    // без запроса к Supabase на каждое обращение; пусто — как раньше, запросом к Supabase.
    supabaseJwtSecret: env.SUPABASE_JWT_SECRET || '',
    s3: {
      endpoint: env.S3_ENDPOINT || '',
      region: env.S3_REGION || 'ru-central-1',
      bucket: env.S3_BUCKET || '',
      accessKeyId: env.S3_ACCESS_KEY_ID || '',
      secretAccessKey: env.S3_SECRET_ACCESS_KEY || '',
    },
    anthropicApiKey: env.ANTHROPIC_API_KEY || '',
    ratesApiKeys: list(env.RATES_API_KEYS),
    security,
    // Своё подключение к базе (src/lib/db.js). Пока маршруты данных не включены, может быть пустым.
    db: {
      url: env.OSP_DB_URL || '',
      caFile: env.OSP_DB_CA_FILE || '',
      poolMax: Number(env.OSP_DB_POOL_MAX) || 5,
      // Пока база в Supabase — authenticated (правила по строкам вторым замком); в базе Яндекса — пусто.
      secondLockRole: env.OSP_DB_SECOND_LOCK_ROLE || '',
    },
    // Шлюз данных /api/db → PostgREST на этом сервере (src/routes/dbGateway.js). Пусто — шлюза нет,
    // маршруты файлов, ИИ и расценок читают данные из Supabase, как раньше.
    dbGateway: {
      upstream: env.OSP_PGRST_URL || '',
      secret: env.OSP_PGRST_JWT_SECRET || '',
      dbRole: env.OSP_PGRST_DB_ROLE || '',
      // Файл-переключатель барьера записи: есть файл — шлюз только читает.
      readOnlyFile: env.OSP_DB_READONLY_FILE || '',
    },
    // Файлы, загруженные до переноса, хранилище cloud.ru общее с прежним порталом (osp.root.sx, Supabase):
    // удаление документа в новом портале убирает строку, а файл оставляет — на него ссылается прежний.
    // '0' — когда прежний портал выключен и его ссылки больше не нужны.
    keepPreTransferFiles: env.OSP_KEEP_PRE_TRANSFER_FILES !== '0',
    // Пересчёт реестра расценок раз в 10 минут (в Supabase это делало расписание pg_cron).
    registryRefresh: env.OSP_REGISTRY_REFRESH === '1',
    // Миниатюры обложек — в память сразу после запуска службы (src/routes/covers.js): первый, кто откроет «Объекты» после
    // выкладки, не ждёт хранилища. '0' — выключить. Нужна своя база (OSP_DB_URL) и хранилище.
    coverWarm: env.OSP_COVER_WARM !== '0',
    // Позиции ВОР для расценки снабжением — заранее, на сервере, раз в 10 минут (src/lib/supplyImport.js): статус
    // «Расценка: N из M» в реестре тендеров на материалы — у всех тендеров, без открытия расценки.
    supplyImport: parseSupplyImport(env),
    larix: parseLarix(env, { dbUrl: env.OSP_DB_URL || '', supabaseUrl: env.SUPABASE_URL || '', supabaseServiceKey: env.SUPABASE_SERVICE_ROLE_KEY || '' }),
    // Сверка договоров с папками Signal: очередь и маршруты /api/signal/* — только при SIGNAL_SYNC=1 и своей базе (OSP_DB_URL).
    signal: parseSignal(env, { strict: strictSignal, portalMaxBytes: security.uploadMaxBytes }),
    // Подключение к EstiMat (только чтение): обнаружение контракта и административная привязка проекта.
    estimat: parseEstimat(env, { strict: strictEstimat }),
    // Выгрузка заявок ДП/ДС для программы на ПК (src/routes/docReview.js): включается OSP_DOC_REVIEW=1.
    docReview: parseDocReview(env),
    // «ИИ-анализ» заявки ДП/ДС: включается OSP_DOC_CHECK_AI=1; методам ключа нужна ещё и включённая выгрузка.
    docCheckAi: parseDocCheckAi(env),
    // Импорт выгрузок «Контур.Фокус»: очередь и воркер (src/lib/focusImportWorker.js); выключен, пока нет OSP_FOCUS_IMPORT=1 и закреплённой границы.
    focusImport: parseFocusImport(env),
    // Вход: supabase — как раньше; both — пилот своего входа; own — только свой вход (src/lib/auth/); keycloak — единый вход СУ-10.
    authMode: parseAuthMode(env.AUTH_MODE),
    oidc: parseOidc(env),
    webGate: parseWebGate(env),
    auth: {
      // Ключи шифрования паролей «id:base64,…», первый — текущий (src/lib/auth/secretBox.js). Секрет.
      keys: env.OSP_AUTH_KEYS || '',
      pilotIds: parsePilot(env.OSP_AUTH_PILOT_IDS),
      publicOrigin: parseOrigin(env.OSP_PUBLIC_ORIGIN),
      idleDays: parseDays(env.OSP_SESSION_IDLE_DAYS, 14, 'OSP_SESSION_IDLE_DAYS'),
      absoluteDays: parseDays(env.OSP_SESSION_MAX_DAYS, 30, 'OSP_SESSION_MAX_DAYS'),
    },
    // Регистрация подрядчика на сайте (src/lib/auth/signup.js): откроется, только если AUTH_MODE=own и задан OSP_CONTRACTOR_SIGNUP=1.
    // OSP_CONTRACTOR_SIGNUP_MODE: manual (по умолчанию) — заявки решает администратор, почта не нужна; email — самостоятельно, по
    // письму: нужна почта. OSP_SMTP_URL — секрет: smtps://логин:пароль@сервер:465 (или smtp://…:587, STARTTLS обязателен).
    signup: {
      enabled: env.OSP_CONTRACTOR_SIGNUP === '1',
      mode: env.OSP_CONTRACTOR_SIGNUP_MODE === 'email' ? 'email' : 'manual',
      smtpUrl: env.OSP_SMTP_URL || '',
      mailFrom: env.OSP_MAIL_FROM || '',
      replyTo: env.OSP_MAIL_REPLY_TO || 'tender.osp@su10.ru',
      notifyEmail: env.OSP_SIGNUP_NOTIFY_EMAIL || '',
      dailyTotal: Number(env.OSP_SIGNUP_DAILY_CAP) || undefined,
    },
    trustProxy: parseTrustProxy(env.OSP_TRUST_PROXY),
    required: parseRequired(env.OSP_API_REQUIRE, parseAuthMode(env.AUTH_MODE)),
  }
}

export function configuredParts(config) {
  const s3 = config.s3
  return {
    supabase: Boolean(config.supabaseUrl && config.supabaseAnonKey),
    supabaseService: Boolean(config.supabaseUrl && config.supabaseServiceKey),
    s3: Boolean(s3.endpoint && s3.bucket && s3.accessKeyId && s3.secretAccessKey),
    anthropic: Boolean(config.anthropicApiKey),
    rates: config.ratesApiKeys.length > 0,
    db: Boolean(config.db?.url),
    token: Boolean(config.supabaseJwtSecret),
    gateway: Boolean(config.dbGateway?.upstream && config.dbGateway?.secret && config.dbGateway?.dbRole),
    larix: Boolean(config.larix?.sync && config.larix.username && config.larix.password),
    // Подключение к Signal задано; /api/health дополнительно требует включённой сверки со схемой в базе (src/app.js).
    signal: Boolean(config.signal?.sync && !config.signal.configErrors?.length && config.signal.clientId && config.signal.clientSecret),
    auth: Boolean(config.auth?.keys && config.authMode && config.authMode !== 'supabase'),
    oidc: config.authMode === 'keycloak' && Boolean(config.oidc?.issuer),
    accessSync: config.authMode === 'keycloak' && Boolean(config.oidc?.admin),
    webGate: Boolean(config.webGate?.enabled),
  }
}
