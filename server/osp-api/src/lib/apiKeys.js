// Ключи API для смежных систем: «Администрирование» → «Доступ к API» (маршруты — src/routes/apiKeys.js, таблицы —
// migration/yandex/20261111_api_keys.sql). В базе — только sha256 ключа: сам ключ администратор видит один раз, при
// выпуске; восстановить его нельзя, только выпустить новый.
//
// Ключи из RATES_API_KEYS (настройки сервера) действуют как раньше и заносятся в тот же список (source = 'env'):
// права у них — из строки, администратор может их переименовать и отозвать; убранный из строки ключ не действует.
//
// Семь видов (семейств) ключа, права не смешиваются: расценки (kp, supply, larix), EstiMat (ровно estimat), выгрузка
// заявок на проверку ДП/ДС (ровно doc_review, программа на ПК), «Тендеры» (ровно tenders) и «Заявки на ДС» (ровно
// dc_requests) — служебные ключи шлюза /api/db, «Заявки на ДС: только создание» (ровно dc_requests_create) — клиентский ключ со своими
// адресами, без шлюза, «Контрагенты» (любое непустое подмножество counterparties_read, counterparties_focus_read,
// counterparties_focus_import — внешний API /api/counterparties/v1).
// Все, кроме расценок, выдаются только в портале (source = 'portal'): ключ из настроек сервера их получить не может.
// Права решает запись в базе, не префикс ключа.
//
// Проверка ключа на запросе к /api/rates/*:
//   • отпечаток есть в базе — решает строка: отозван или удалён — отказ; срок истёк — отказ; ключ из настроек
//     сервера, которого в строке уже нет, — отказ; иначе права строки (у ключа из настроек — права из строки).
//   • Источник истины задаёт режим OSP_API_KEYS_SOURCE (src/config.js, parseSecurity):
//     db (по умолчанию) — только база. Нет подключения, нет таблицы, база не ответила, ключа из настроек ещё нет в
//       списке — исключение, вызывающий отвечает 503. Отозванный ключ из настроек так не оживает ни при сбое, ни
//       после перезапуска службы.
//     env — прежнее поведение до миграции 20261111: отпечатка в базе нет или база не ответила — ключ из настроек
//       сервера. Задаётся только явно.
// Журнал вызовов пишется после ответа и его не задерживает; при барьере записи не пишется. В журнал службы — только
// код ошибки базы: в тексте бывают значения (отпечаток ключа в сообщении о нарушении уникальности).
import { createHash, randomBytes } from 'node:crypto'

export const ESTIMAT_SCOPE = 'estimat'
export const DOC_REVIEW_SCOPE = 'doc_review'
// Внешний API «Тендеры» (решение владельца 15.12.2026): служебный ключ без учётки — шлюз /api/db/* и файлы тендеров
// (src/lib/tendersApi.js), разделы tenders, tenders_materials, vors, полный доступ.
export const TENDERS_SCOPE = 'tenders'
// Внешний API «Заявки на ДС» (решение владельца 25.12.2026): такой же служебный ключ для раздела /dc-requests (src/lib/dcRequestsApi.js).
export const DC_REQUESTS_SCOPE = 'dc_requests'
// Служебные ключи без учётки: их допускает src/lib/serviceApi.js.
export const SERVICE_SCOPES = Object.freeze([TENDERS_SCOPE, DC_REQUESTS_SCOPE])
export const RATE_RESOURCE_CODES = Object.freeze(['kp', 'supply', 'larix'])
// Клиентский ключ «Заявки на ДС: только создание» (решение владельца 28.12.2026): создать заявку и приложить к ней файл; шлюз /api/db ему закрыт
// (src/lib/dcRequestsCreateApi.js).
export const DC_REQUESTS_CREATE_SCOPE = 'dc_requests_create'
export const CLIENT_SCOPES = Object.freeze([DC_REQUESTS_CREATE_SCOPE])
// Отдельные виды ключа: право одно, ключ выдаётся только в портале.
export const DEDICATED_SCOPES = Object.freeze([ESTIMAT_SCOPE, DOC_REVIEW_SCOPE, ...SERVICE_SCOPES, ...CLIENT_SCOPES])
// Семейство «Контрагенты» (миграция 20270331): три права, ключу можно открыть любое непустое подмножество; только портал.
// Право маршрута — ровно одно из них; api_key_calls.resource пишется кодом права.
export const COUNTERPARTIES_FAMILY = 'counterparties'
export const CP_READ = 'counterparties_read'
export const CP_FOCUS_READ = 'counterparties_focus_read'
export const CP_FOCUS_IMPORT = 'counterparties_focus_import'
export const COUNTERPARTIES_SCOPES = Object.freeze([CP_READ, CP_FOCUS_READ, CP_FOCUS_IMPORT])
// Права, которые не бывают у ключа расценок и ключа из настроек сервера (RATES_API_KEYS их не задаёт).
export const NON_RATES_SCOPES = Object.freeze([...DEDICATED_SCOPES, ...COUNTERPARTIES_SCOPES])
// checkPath — адрес проверки ключа, examplePath — адрес примера запроса (вкладка «Доступ к API» берёт их отсюда);
// path — адрес раздела целиком.
export const API_RESOURCES = [
  { code: 'kp', label: 'Расценки от подрядчиков (КП)', path: '/api/rates/kp', hint: 'Цены подрядчиков из КП по тендерам ОСП: материалы и работы',
    checkPath: '/api/rates/health', examplePath: '/api/rates/kp?limit=10' },
  { code: 'supply', label: 'Расценки от снабжения СУ-10', path: '/api/rates/supply', hint: 'Цены снабжения по материалам ВОР тендеров',
    checkPath: '/api/rates/health', examplePath: '/api/rates/supply?limit=10' },
  { code: 'larix', label: 'Договорные расценки (Larix)', path: '/api/rates/larix', hint: 'Цены материалов и работ из ВОР договоров Larix.CPM',
    checkPath: '/api/rates/health', examplePath: '/api/rates/larix?limit=10' },
  { code: ESTIMAT_SCOPE, label: 'Интеграция EstiMat (живые ВОР)', path: '/api/integration/v1/tenders', hint: 'Отдельный ключ только для интеграции; входящий API и пилот включаются отдельно',
    checkPath: '/api/integration/v1/tenders', examplePath: '/api/integration/v1/tenders?estimatProjectId=<UUID-проекта>&active=true' },
  { code: DOC_REVIEW_SCOPE, label: 'Заявки на проверку ДП/ДС: выгрузка', path: '/api/doc-review/v1', hint: 'Отдельный ключ для программы выгрузки заявок и документов на ПК: чтение выгрузки, запись журнала обработки ИИ и сообщений в обсуждение заявки (заявки и файлы не меняет), один ключ на одну установку',
    checkPath: '/api/doc-review/v1/me', examplePath: '/api/doc-review/v1/index' },
  { code: TENDERS_SCOPE, label: 'Тендеры: полный доступ (служебный ключ)', path: '/api/db', hint: 'Всё, что раздел «Тендеры» (с тендерами на материалы и ВОР) делает в веб-версии: шлюз данных /api/db/* и файлы тендеров. Служебный: без учётки, правила базы по строкам не действуют',
    checkPath: '/api/tenders-api/v1/me', examplePath: '/api/db/tenders?select=id,public_tender_number,work_description,status&tender_type=eq.main&deleted_at=is.null&order=start_date.desc.nullslast,id&limit=10' },
  { code: DC_REQUESTS_SCOPE, label: 'Заявки на ДС: полный доступ (служебный ключ)', path: '/api/db', hint: 'Всё, что раздел «Заявки на ДС» делает в веб-версии, кроме безвозвратного удаления: шлюз данных /api/db/* и файлы заявок. Служебный: без учётки, видны заявки всех объектов',
    checkPath: '/api/dc-requests-api/v1/me', examplePath: '/api/db/dc_requests?select=id,request_number,ds_number,status,objects(name),counterparties(name)&deleted_at=is.null&order=created_at.desc,id&limit=10' },
  { code: DC_REQUESTS_CREATE_SCOPE, label: 'Заявки на ДС: только создание (клиентский ключ)', path: '/api/dc-requests-create/v1', hint: 'Создать заявку на ДС и приложить к ней файлы в течение суток; для выбора — списки объектов (название) и контрагентов (название, ИНН). Реестр заявок не виден; правки и удаления нет',
    checkPath: '/api/dc-requests-create/v1/me', examplePath: '/api/dc-requests-create/v1/objects?limit=10' },
  { code: CP_READ, label: 'Контрагенты — чтение', path: '/api/counterparties/v1', hint: 'Поиск, список и карточка контрагента: наименование, ИНН, КПП, статус, адреса',
    checkPath: '/api/counterparties/v1/me', examplePath: '/api/counterparties/v1?limit=10' },
  { code: CP_FOCUS_READ, label: 'Отчёт Контур.Фокуса — чтение', path: '/api/counterparties/v1/{id}/focus', hint: 'Актуальный отчёт Контур.Фокуса по карточке контрагента: сведения, проверки, финансы, арбитраж',
    checkPath: '/api/counterparties/v1/me', examplePath: '/api/counterparties/v1/<UUID-контрагента>/focus' },
  { code: CP_FOCUS_IMPORT, label: 'Отчёт Контур.Фокуса — загрузка', path: '/api/counterparties/v1/imports', hint: 'Загрузка выгрузки XLSX и ход её обработки; приём файлов включается отдельно',
    checkPath: '/api/counterparties/v1/me', examplePath: '/api/counterparties/v1/me' },
]
export const RESOURCE_CODES = Object.freeze(API_RESOURCES.map((r) => r.code))

// Семейство ключа определяется сохранёнными правами, не префиксом. Никаких смешанных scopes.
export function scopeFamily(scopes) {
  if (!Array.isArray(scopes) || !scopes.length) return null
  if (scopes.length === 1 && DEDICATED_SCOPES.includes(scopes[0])) return scopes[0]
  if ([...scopes].every((s) => RATE_RESOURCE_CODES.includes(s))) return 'rates'
  return [...scopes].every((s) => COUNTERPARTIES_SCOPES.includes(s)) ? COUNTERPARTIES_FAMILY : null
}
const validScopes = (scopes) => {
  if (!scopeFamily(scopes)) {
    throw new ApiKeyError(400, 'OSP_API_KEY_SCOPES', 'Права ключа не смешиваются: расценки, EstiMat, выгрузка заявок ДП/ДС, «Тендеры», «Заявки на ДС» (полный доступ и только создание) и «Контрагенты» — отдельные типы ключей')
  }
  return RESOURCE_CODES.filter((s) => scopes.includes(s))
}
// Отдельный вид ключа до своей миграции прежний CHECK не пропускает: понятный отказ вместо ошибки базы.
const SCOPE_MIGRATIONS = {
  [ESTIMAT_SCOPE]: ['Ключи EstiMat', '20270320_estimat_api_key_scope'],
  [DOC_REVIEW_SCOPE]: ['Ключи выгрузки заявок ДП/ДС', '20270327_api_keys_doc_review'],
  [TENDERS_SCOPE]: ['Ключи API «Тендеры»', '20270328_api_keys_tenders'],
  [DC_REQUESTS_SCOPE]: ['Ключи API «Заявки на ДС»', '20270418_api_keys_dc_requests'],
  [DC_REQUESTS_CREATE_SCOPE]: ['Клиентские ключи «Заявки на ДС»', '20270419_api_keys_dc_requests_create'],
  [COUNTERPARTIES_FAMILY]: ['Ключи «Контрагентов»', '20270331_api_keys_counterparties'],
}

export const KEY_PREFIX = 'osp_'
export const ESTIMAT_KEY_PREFIX = 'osp_est_'
// Точная форма нового ключа. Старый ключ расценок может случайно начинаться так же,
// но у него другая длина. Назначение сохранённого ключа решает запись БД.
export const isDedicatedEstimatKey = (key) => typeof key === 'string' && key.length === ESTIMAT_KEY_PREFIX.length + 43 && /^osp_est_[A-Za-z0-9_-]{43}$/.test(key)
// Сколько первых знаков ключа видно в списке: у выпущенного — «osp_» и 8 знаков (48 бит из 256), у ключа из
// настроек сервера — 4 знака (строку на сервере мог задать человек, и ключ бывает короче).
const SHOWN_PORTAL = KEY_PREFIX.length + 8
const SHOWN_ESTIMAT = ESTIMAT_KEY_PREFIX.length + 8
const SHOWN_ENV = 4
export const CALLS_KEEP_DAYS = 90
// Отказы сохраняются кодом, текст — у интерфейса и в ответе API.
export const REFUSALS = {
  revoked: 'Ключ отозван администратором портала — запросите новый',
  expired: 'Срок действия ключа истёк — запросите новый',
  removed: 'Ключ отключён на сервере — запросите новый',
  forbidden_resource: 'Этому ключу ресурс не открыт',
}
// Нет таблиц (миграция не применена): проверяем снова не раньше чем через 5 минут, без перезапуска.
const MISSING_CODES = new Set(['42P01', '3F000'])
const RECHECK_MS = 5 * 60_000
const MISS_TTL_MS = 60_000
const MISS_MAX = 5000
// Записей журнала в работе одновременно: больше — новые пропускаются (ответ API важнее журнала).
const MAX_PENDING = 20

export const hashKey = (key) => createHash('sha256').update(String(key), 'utf8').digest('hex')
export const newKey = () => KEY_PREFIX + randomBytes(32).toString('base64url')
const newEstimatKey = () => ESTIMAT_KEY_PREFIX + randomBytes(32).toString('base64url')

export class ApiKeyError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}
const NO_DB = () => new ApiKeyError(503, 'OSP_API_KEYS_NO_DB', 'Ключи API хранятся в базе нового портала: у сервера нет подключения к ней (OSP_DB_URL)')
const NO_TABLE = () => new ApiKeyError(503, 'OSP_API_KEYS_MISSING', 'Ключи API ещё не настроены: не применена миграция 20261111_api_keys')
const NOT_FOUND = () => new ApiKeyError(404, 'OSP_API_KEY_NOT_FOUND', 'Ключ не найден — обновите список')

// Строка ключа для списка: без отпечатка. Состояние считает база (срок — по Москве).
const KEY_COLUMNS = `k.id, k.name, k.key_prefix, k.scopes, k.source, k.note, to_char(k.expires_on, 'YYYY-MM-DD') as expires_on,
  k.created_at, k.created_by_name, k.updated_at, k.updated_by_name, k.revoked_at, k.revoked_by_name, k.revoke_reason,
  k.env_missing_at, k.last_used_at,
  case when k.revoked_at is not null then 'revoked'
       when k.source = 'env' and k.env_missing_at is not null then 'removed'
       when k.source = 'portal' and k.expires_on < (now() at time zone 'Europe/Moscow')::date then 'expired'
       else 'active' end as status,
  (select count(*) from osp_private.api_key_calls c where c.key_id = k.id and c.at > now() - interval '1 day')::int as calls_day,
  (select count(*) from osp_private.api_key_calls c where c.key_id = k.id and c.at > now() - interval '1 day' and (c.status >= 400 or c.reason is not null))::int as errors_day`
const LIST_SQL = `select ${KEY_COLUMNS} from osp_private.api_keys k
  where k.deleted_at is null and ($1::uuid is null or k.id = $1)
  order by (k.revoked_at is null) desc, k.created_at desc, k.id`
// expires_on — to_char, а не ::text: вид date::text зависит от DateStyle сеанса, а срок ключа отдают /me выгрузки заявок и «Контрагентов».
const LOOKUP_SQL = `select id, name, key_prefix, to_char(expires_on, 'YYYY-MM-DD') as expires_on, scopes, source,
  (revoked_at is not null or deleted_at is not null) as revoked,
  coalesce(expires_on < (now() at time zone 'Europe/Moscow')::date, false) as expired
  from osp_private.api_keys where key_hash = $1`
const ENV_UPSERT_SQL = `insert into osp_private.api_keys (name, key_prefix, key_hash, scopes, source, created_by_name)
  select format('Ключ из настроек сервера № %s', u.n), u.p, u.h, string_to_array(u.s, '+'), 'env', 'Настройки сервера'
  from unnest($1::text[], $2::text[], $3::text[], $4::int[]) as u(h, p, s, n)
  on conflict (key_hash) do update set scopes = excluded.scopes, env_missing_at = null
  where osp_private.api_keys.source = 'env'`
const ENV_MISSING_SQL = `update osp_private.api_keys set env_missing_at = now()
  where source = 'env' and env_missing_at is null and not (key_hash = any($1::text[]))`
const CALL_SQL = `insert into osp_private.api_key_calls (key_id, resource, status, row_count, ms, ip, reason)
  values ($1, $2, $3, $4, $5, $6, $7)`
const CALLS_SQL = `select c.id, c.at, c.key_id, k.name as key_name, k.key_prefix, (k.deleted_at is not null) as key_deleted,
  c.resource, c.status, c.row_count, c.ms, c.ip, c.reason
  from osp_private.api_key_calls c join osp_private.api_keys k on k.id = c.key_id
  where ($1::uuid is null or c.key_id = $1) and (not $2::boolean or c.status >= 400 or c.reason is not null) and ($3::bigint is null or c.id < $3)
  order by c.id desc limit $4`

const iso = (v) => (v ? new Date(v).toISOString() : null)

export function keyView(row) {
  return {
    id: row.id,
    name: row.name,
    prefix: row.key_prefix,
    scopes: RESOURCE_CODES.filter((r) => (row.scopes || []).includes(r)),
    source: row.source,
    note: row.note || '',
    expiresOn: row.expires_on || null,
    status: row.status,
    createdAt: iso(row.created_at),
    createdByName: row.created_by_name || '',
    updatedAt: iso(row.updated_at),
    updatedByName: row.updated_by_name || '',
    revokedAt: iso(row.revoked_at),
    revokedByName: row.revoked_by_name || '',
    revokeReason: row.revoke_reason || '',
    envMissingAt: iso(row.env_missing_at),
    lastUsedAt: iso(row.last_used_at),
    callsDay: row.calls_day ?? 0,
    errorsDay: row.errors_day ?? 0,
  }
}

// Сегодня по Москве — «ГГГГ-ММ-ДД»: срок действия ключа считается по московским дням.
export function moscowToday(now = Date.now()) {
  return new Date(now + 3 * 3600_000).toISOString().slice(0, 10)
}

// envEntries — разобранная строка RATES_API_KEYS: [{ key, resources }].
export function createApiKeyStore({ db, envEntries = [], log = null, isReadOnly = () => false, now = Date.now, source = 'db' }) {
  if (source !== 'db' && source !== 'env') throw new Error(`apiKeys: неизвестный источник ключей ${source}`)
  const dbOnly = source === 'db'
  const env = new Map() // отпечаток → { index, resources, prefix }
  envEntries.forEach((k, i) => {
    if (isDedicatedEstimatKey(k.key) || scopeFamily(k.resources) !== 'rates') {
      log?.error?.({ entry: i + 1 }, 'RATES_API_KEYS: запись пропущена — ключ или права не для расценок')
      return
    }
    const hash = hashKey(k.key)
    if (!env.has(hash)) env.set(hash, { index: i + 1, resources: k.resources, prefix: String(k.key).slice(0, SHOWN_ENV) })
  })
  let missingUntil = 0
  const tableMissing = () => now() < missingUntil
  const noteMissing = (err) => {
    if (!MISSING_CODES.has(String(err?.code || ''))) return false
    missingUntil = now() + RECHECK_MS
    return true
  }
  const pending = new Set()
  let dropped = 0

  const envKey = (hash) => {
    const e = env.get(hash)
    return e ? { id: null, limitKey: `env${e.index}`, name: `Ключ из настроек сервера № ${e.index}`, source: 'env', resources: e.resources } : null
  }

  // Ключ из запроса → { ok: true, key } | { ok: false, key, reason } | null (неизвестен). Бросает, когда проверить ключ
  // нельзя: вызывающий отвечает 503. В режиме db — всегда, когда база не ответила или ключа из настроек ещё нет в списке;
  // в режиме env — только если база не ответила, а в настройках сервера такого ключа нет.
  // Неизвестные отпечатки — минуту в памяти: повтор того же неверного ключа не идёт в базу. Новый ключ выпускается случайным,
  // в этом списке его быть не может.
  const misses = new Map() // отпечаток → время
  const NOT_SYNCED = () => new ApiKeyError(503, 'OSP_API_KEYS_SYNC', 'Ключ из настроек сервера ещё не занесён в список ключей — повторите позже')
  async function resolve(provided) {
    const hash = hashKey(provided)
    const fromEnv = envKey(hash)
    const fallback = fromEnv && !isDedicatedEstimatKey(provided) ? { ok: true, key: fromEnv } : null
    if (dbOnly && !db) throw NO_DB()
    if (!dbOnly && (!db || tableMissing())) return fallback
    const missAt = misses.get(hash)
    if (!fromEnv && missAt !== undefined && now() - missAt < MISS_TTL_MS) return null
    let row
    try {
      row = await db.read(null, async (tx) => (await tx.query(LOOKUP_SQL, [hash])).rows[0] || null)
    } catch (err) {
      if (dbOnly) {
        if (MISSING_CODES.has(String(err?.code || ''))) throw NO_TABLE()
        throw err
      }
      if (noteMissing(err) || fromEnv) {
        if (fromEnv && !MISSING_CODES.has(String(err?.code || ''))) log?.warn({ code: err?.code }, 'api key lookup failed, server key used')
        return fallback
      }
      throw err
    }
    if (!row) {
      if (!fromEnv) {
        misses.delete(hash)
        misses.set(hash, now())
        while (misses.size > MISS_MAX) misses.delete(misses.keys().next().value)
        return null
      }
      // Режим db: ключ из настроек действует, только когда он в списке (там видно, не отозван ли он).
      if (dbOnly) throw NOT_SYNCED()
      return fallback
    }
    const key = { id: row.id, limitKey: row.id, name: row.name, source: row.source }
    if (row.revoked) return { ok: false, key, reason: 'revoked' }
    if (row.source === 'env') {
      if (!fromEnv) return { ok: false, key, reason: 'removed' }
      return { ok: true, key: { ...key, resources: fromEnv.resources } }
    }
    if (row.expired) return { ok: false, key, reason: 'expired' }
    if (row.source !== 'portal' || !scopeFamily(row.scopes)) return { ok: false, key, reason: 'forbidden_resource' }
    return { ok: true, key: { ...key, resources: RESOURCE_CODES.filter((r) => row.scopes.includes(r)) } }
  }

  // Ключ из базы по отпечатку для нового API (отдельный вид или «Контрагенты»): только строка портала, без доверия окружению
  // сервера даже при OSP_API_KEYS_SOURCE=env. Нет подключения — ошибка 503 вызывающему; ключа нет или id не UUID — null;
  // отозван или срок истёк — { ok: false, reason }. Иначе — { row, key } для проверки семейства и права.
  async function lookupPortal(provided, dbOptions) {
    if (!db) throw NO_DB()
    let row
    try {
      row = await db.read(null, async (tx) => (await tx.query(LOOKUP_SQL, [hashKey(provided)])).rows[0] || null, dbOptions)
    } catch (err) {
      if (MISSING_CODES.has(String(err?.code || ''))) throw NO_TABLE()
      throw err
    }
    if (!row || typeof row.id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id)) return null
    // prefix и expiresOn — для GET /api/doc-review/v1/me (ТЗ, п. 4.1) и GET /api/counterparties/v1/me: первые знаки ключа и последний день действия.
    const key = { id: row.id, limitKey: row.id, name: row.name, source: row.source, prefix: row.key_prefix ?? null, expiresOn: row.expires_on ?? null }
    if (row.revoked) return { row, key, refused: { ok: false, key, reason: 'revoked' } }
    if (row.expired) return { row, key, refused: { ok: false, key, reason: 'expired' } }
    return { row, key }
  }

  // Ключи отдельного вида (EstiMat — входящий API Э6, doc_review — выгрузка заявок на проверку ДП/ДС): только
  // сохранённый ключ портала ровно с этим правом. Даже при OSP_API_KEYS_SOURCE=env не доверяем строке окружения,
  // нет допуска без базы. id — обязательный для журнала/идемпотентности; префикс ключа не является правом.
  async function resolveDedicated(provided, scope, dbOptions) {
    const found = await lookupPortal(provided, dbOptions)
    if (!found) return null
    if (found.refused) return found.refused
    const { row, key } = found
    if (row.source !== 'portal' || scopeFamily(row.scopes) !== scope) return { ok: false, key, reason: 'forbidden_resource' }
    return { ok: true, key: { ...key, resources: [scope] } }
  }
  const resolveEstimat = (provided, dbOptions) => resolveDedicated(provided, ESTIMAT_SCOPE, dbOptions)
  // Выгрузка заявок: проверку вызывают маршруты /api/doc-review/v1/*.
  const resolveDocReview = (provided, dbOptions) => resolveDedicated(provided, DOC_REVIEW_SCOPE, dbOptions)
  // Служебные ключи («Тендеры», «Заявки на ДС»): шлюз данных и файлы раздела (src/lib/serviceApi.js). scope — раздел, ключ которого нужен
  // маршруту; null — любой служебный (шлюз): клиентский ключ (CLIENT_SCOPES) шлюз не открывает, только свои маршруты со своим scope.
  // key.resources — раздел ключа, в том числе у отозванного и чужого маршруту: по нему журнал.
  async function resolveService(provided, scope = null, dbOptions) {
    if (scope !== null && !SERVICE_SCOPES.includes(scope) && !CLIENT_SCOPES.includes(scope)) throw new Error(`apiKeys: неизвестный служебный раздел ${scope}`)
    const found = await lookupPortal(provided, dbOptions)
    if (!found) return null
    const { row } = found
    const family = row.source === 'portal' ? scopeFamily(row.scopes) : null
    const key = { ...found.key, resources: SERVICE_SCOPES.includes(family) || CLIENT_SCOPES.includes(family) ? [family] : [] }
    if (found.refused) return { ...found.refused, key }
    if (scope === null ? !SERVICE_SCOPES.includes(family) : family !== scope) return { ok: false, key, reason: 'forbidden_resource' }
    return { ok: true, key }
  }

  // «Контрагенты» (/api/counterparties/v1/*): ключ портала семейства counterparties; right — точное право маршрута (одно из
  // COUNTERPARTIES_SCOPES), null — любое право семейства (проверка ключа /me). Нет семейства или права — forbidden_resource,
  // а в ответе key.resources — все права ключа (RESOURCE_CODES-порядком), missing — чего не хватило: 'family' | 'right'.
  async function resolveCounterparties(provided, right = null, dbOptions) {
    if (right !== null && !COUNTERPARTIES_SCOPES.includes(right)) throw new Error(`apiKeys: неизвестное право «Контрагентов» ${right}`)
    const found = await lookupPortal(provided, dbOptions)
    if (!found) return null
    if (found.refused) return found.refused
    const { row, key } = found
    if (row.source !== 'portal' || scopeFamily(row.scopes) !== COUNTERPARTIES_FAMILY) return { ok: false, key, reason: 'forbidden_resource', missing: 'family' }
    const resources = RESOURCE_CODES.filter((r) => row.scopes.includes(r))
    if (right !== null && !resources.includes(right)) return { ok: false, key: { ...key, resources }, reason: 'forbidden_resource', missing: 'right' }
    return { ok: true, key: { ...key, resources } }
  }

  // Запись журнала — после ответа, без ожидания. Ключа нет в базе (только в настройках сервера) — не пишется.
  function logCall({ keyId, resource, status, rows = null, ms = null, ip = null, reason = null }) {
    if (!db || !keyId || tableMissing() || isReadOnly()) return
    if (pending.size >= MAX_PENDING) {
      dropped += 1
      if (dropped === 1 || dropped % 100 === 0) log?.warn({ dropped }, 'api key calls: journal is behind, entries skipped')
      return
    }
    const job = db.write(null, async (tx) => {
      await tx.query(CALL_SQL, [keyId, String(resource).slice(0, 40), status, rows, ms === null ? null : Math.max(0, Math.round(ms)),
        ip ? String(ip).slice(0, 64) : null, reason])
      // «Последнее использование» — подсказка администратору, а не запись, ради которой стоит ждать: применение импорта «Контур.Фокус» держит
      // FOR SHARE на строке ключа на всё время транзакции (до минуты и больше), и обычный UPDATE встал бы за ней на lock_timeout — вместе со
      // вставкой журнала в той же транзакции. Занятая строка пропускается (skip locked): вставка в журнал (она берёт только FOR KEY SHARE,
      // совместимый с FOR SHARE) проходит без ожидания, метка обновится следующим вызовом.
      await tx.query('update osp_private.api_keys set last_used_at = now() where id = (select id from osp_private.api_keys where id = $1 for no key update skip locked)', [keyId])
    }).catch((err) => {
      if (!noteMissing(err)) log?.warn({ code: err?.code || err?.name }, 'api key call log')
    }).finally(() => pending.delete(job))
    pending.add(job)
  }

  // Ключи из настроек сервера — в список (при запуске; не вышло — повторит служба).
  async function syncEnv() {
    if (!db) return { skipped: 'no_db' }
    if (isReadOnly()) return { skipped: 'readonly' }
    const list = [...env.entries()]
    try {
      return await db.write(null, async (tx) => {
        if (list.length) {
          await tx.query(ENV_UPSERT_SQL, [list.map(([h]) => h), list.map(([, e]) => e.prefix),
            list.map(([, e]) => e.resources.join('+')), list.map(([, e]) => e.index)])
        }
        const gone = await tx.query(ENV_MISSING_SQL, [list.map(([h]) => h)])
        return { registered: list.length, removed: gone.rowCount }
      })
    } catch (err) {
      if (noteMissing(err)) return { skipped: 'missing' }
      throw err
    }
  }

  async function cleanup() {
    if (!db || tableMissing() || isReadOnly()) return 0
    try {
      return await db.write(null, async (tx) =>
        (await tx.query(`delete from osp_private.api_key_calls where at < now() - make_interval(days => $1)`, [CALLS_KEEP_DAYS])).rowCount)
    } catch (err) {
      if (noteMissing(err)) return 0
      throw err
    }
  }

  // Действия администратора: права проверил маршрут, здесь — служебная операция с именем того, кто сделал.
  async function admin(kind, fn) {
    if (!db) throw NO_DB()
    try {
      return await db[kind](null, fn)
    } catch (err) {
      if (noteMissing(err)) throw NO_TABLE()
      throw err
    }
  }
  const readKey = async (tx, id) => {
    const row = (await tx.query(LIST_SQL, [id])).rows[0]
    if (!row) throw NOT_FOUND()
    return keyView(row)
  }

  const list = () => admin('read', async (tx) => (await tx.query(LIST_SQL, [null])).rows.map(keyView))

  // Новый ключ: сам ключ — только в ответе этого вызова.
  async function issue({ actor, name, scopes, expiresOn = null, note = null }) {
    const chosen = validScopes(scopes)
    const family = scopeFamily(chosen)
    const estimat = family === ESTIMAT_SCOPE
    const secret = estimat ? newEstimatKey() : newKey()
    let key
    try {
      key = await admin('write', async (tx) => {
        const { rows } = await tx.query(`insert into osp_private.api_keys (name, key_prefix, key_hash, scopes, source, note, expires_on,
            created_by, created_by_name) values ($1, $2, $3, $4::text[], 'portal', $5, $6::date, $7, $8) returning id`,
        [name, secret.slice(0, estimat ? SHOWN_ESTIMAT : SHOWN_PORTAL), hashKey(secret), chosen, note || null, expiresOn || null, actor.id, actor.name])
        return readKey(tx, rows[0].id)
      })
    } catch (err) {
      if (SCOPE_MIGRATIONS[family] && err?.code === '23514' && err?.constraint === 'api_keys_scopes_check') {
        const [what, migration] = SCOPE_MIGRATIONS[family]
        throw new ApiKeyError(503, 'OSP_API_KEY_SCOPE_MISSING', `${what} ещё не настроены: не применена миграция ${migration}`)
      }
      throw err
    }
    return { key, secret }
  }

  // Правка: название и примечание — у любого ключа; права и срок — только у выпущенного в портале и действующего.
  async function update(id, patch, actor) {
    const chosen = patch.scopes === undefined ? undefined : validScopes(patch.scopes)
    return admin('write', async (tx) => {
      const { rows } = await tx.query('select source, scopes, revoked_at from osp_private.api_keys where id = $1 and deleted_at is null for update', [id])
      if (!rows[0]) throw NOT_FOUND()
      const touchesAccess = patch.scopes !== undefined || patch.expiresOn !== undefined
      if (touchesAccess && rows[0].source === 'env') {
        throw new ApiKeyError(409, 'OSP_API_KEY_ENV', 'Права ключа из настроек сервера задаёт строка RATES_API_KEYS. Чтобы управлять ключом здесь — выпустите новый, а прежний отзовите')
      }
      if (touchesAccess && rows[0].revoked_at) {
        throw new ApiKeyError(409, 'OSP_API_KEY_REVOKED', 'Ключ отозван: права и срок не меняются — выпустите новый')
      }
      if (chosen !== undefined && scopeFamily(rows[0].scopes) !== scopeFamily(chosen)) {
        throw new ApiKeyError(409, 'OSP_API_KEY_SCOPE_FAMILY', 'Тип ключа API нельзя менять: отзовите прежний и выпустите новый')
      }
      const sets = []
      const args = [id]
      const set = (column, value, cast = '') => { args.push(value); sets.push(`${column} = $${args.length}${cast}`) }
      if (patch.name !== undefined) set('name', patch.name)
      if (patch.note !== undefined) set('note', patch.note || null)
      if (chosen !== undefined) set('scopes', chosen, '::text[]')
      if (patch.expiresOn !== undefined) set('expires_on', patch.expiresOn || null, '::date')
      if (sets.length) {
        set('updated_by', actor.id)
        set('updated_by_name', actor.name)
        await tx.query(`update osp_private.api_keys set ${sets.join(', ')}, updated_at = now() where id = $1`, args)
      }
      return readKey(tx, id)
    })
  }

  // Отзыв — сразу и навсегда; повторный отзыв ничего не меняет.
  async function revoke(id, actor, reason = null) {
    return admin('write', async (tx) => {
      await tx.query(`update osp_private.api_keys set revoked_at = now(), revoked_by = $2, revoked_by_name = $3, revoke_reason = $4
        where id = $1 and deleted_at is null and revoked_at is null`, [id, actor.id, actor.name, reason || null])
      return readKey(tx, id)
    })
  }

  // Удаление — из списка; ключ при этом отзывается, строка с отпечатком и журнал остаются.
  async function remove(id, actor) {
    return admin('write', async (tx) => {
      const { rowCount } = await tx.query(`update osp_private.api_keys set
          revoked_at = coalesce(revoked_at, now()), revoked_by = coalesce(revoked_by, $2), revoked_by_name = coalesce(revoked_by_name, $3),
          deleted_at = now(), deleted_by = $2, deleted_by_name = $3
        where id = $1 and deleted_at is null`, [id, actor.id, actor.name])
      if (!rowCount) throw NOT_FOUND()
      return { ok: true }
    })
  }

  async function calls({ keyId = null, errorsOnly = false, before = null, limit = 100 }) {
    return admin('read', async (tx) => {
      const { rows } = await tx.query(CALLS_SQL, [keyId, errorsOnly, before, limit + 1])
      return {
        calls: rows.slice(0, limit).map((r) => ({
          id: Number(r.id), at: iso(r.at), keyId: r.key_id, keyName: r.key_name, keyPrefix: r.key_prefix, keyDeleted: r.key_deleted,
          resource: r.resource, status: r.status, rows: r.row_count, ms: r.ms, ip: r.ip || '', reason: r.reason || '',
        })),
        hasMore: rows.length > limit,
      }
    })
  }

  return {
    resolve, resolveEstimat, resolveDocReview, resolveService, resolveCounterparties, logCall, syncEnv, cleanup, list, issue, update, revoke, remove, calls,
    // Дождаться записей журнала (тесты, остановка службы).
    idle: () => Promise.allSettled([...pending]),
  }
}
