// Внешний API «Тендеры» (решение владельца 15.12.2026): всё, что делает раздел «Тендеры» веб-версии, — для автоматизации
// внешними процессами. Ключ API портала с единственным разделом tenders (src/lib/apiKeys.js, resolveTenders) в заголовке
// X-API-Key; ключ в параметре адреса не принимается (адреса попадают в журналы).
//
//   • Данные — тот же шлюз /api/db/* (src/routes/dbGateway.js), язык запросов PostgREST, как у веб-версии.
//   • Файлы тендеров — POST /api/tenders-api/v1/files (src/routes/s3Presign.js): те же действия, что /api/fn/s3-presign, и list.
//   • Проверка ключа — GET /api/tenders-api/v1/me.
//
// Ключ СЛУЖЕБНЫЙ, без учётки (решение владельца после разбора последствий, 15.12.2026): в PostgREST уходит роль service_role —
// правила базы по строкам не действуют, запреты триггеров «без вошедшего — без проверки» (закрытие тендера ОС без понятийного
// соглашения, перенос раздела не администратором) не срабатывают, автор в журналах и у файлов пуст. Поэтому граница доступа —
// только здесь, в шлюзе:
//   • разделы ключа — tenders, tenders_materials, vors (просмотр и правка); варианты правил «по роли» и «администратор» ключу не
//     засчитываются;
//   • правило "employee" (любой сотрудник) — только чтение справочников из REFERENCE_TABLES; запись и вызов функций по нему — нет;
//   • справочное чтение проверяется всегда (пробный режим OSP_DB_SECTIONS_READ_REFERENCE=log к ключу не применяется);
//   • файлы — только владельцы tender (тендер, документ тендера) и заявка на ВОР.
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT } from './db.js'
import { REFUSALS, TENDERS_SCOPE } from './apiKeys.js'

export const TENDERS_API_SECTIONS = Object.freeze(['tenders', 'tenders_materials', 'vors'])
// Справочники (правило "employee"), которые читает раздел «Тендеры»: объекты, контрагенты и их контакты, сотрудники для выбора
// ответственных, отделы, настройки папок и шаблоны раздела. Остальное, что открыто любому сотруднику (задачи, документы объектов,
// кадры объекта), ключу не нужно: правил по строкам у служебного ключа нет, и он читал бы их целиком.
export const REFERENCE_TABLES = Object.freeze([
  'app_settings', 'company_departments', 'contacts', 'cost_plan_economists', 'counterparties', 'counterparty_contacts',
  'departments', 'employee_directory', 'objects', 'public_open_tenders', 'section_templates',
])
// Таблицы владельцев файлов, доступные ключу (src/routes/s3Presign.js, OWNER_TABLES).
export const FILE_OWNER_TABLES = Object.freeze({ tender: ['tenders', 'tender_docs'], general: ['vor_requests'] })

export const TENDERS_API_ME_URL = '/api/tenders-api/v1/me'
export const TENDERS_API_FILES_URL = '/api/tenders-api/v1/files'
const reasonOf = (what) => `Внешний API «Тендеры»: ${what}; служебный ключ API портала с разделом ${TENDERS_SCOPE} в заголовке X-API-Key (решение владельца 15.12.2026)`
export const TENDERS_API_ME_REASON = reasonOf('проверка ключа, без данных')
export const TENDERS_API_FILES_REASON = reasonOf('файлы тендеров и заявок на ВОР — ссылки на загрузку и скачивание, список, переименование, удаление')

export const TENDERS_API_ROLE = 'api_tenders'
export const TENDERS_API_ACTOR = (key) => `API: ${String(key?.name || 'ключ «Тендеры»').slice(0, 180)}`

// Права ключа для решения по карте разделов (src/lib/dbSections.js, evaluateKeyRule).
const sections = new Set(TENDERS_API_SECTIONS)
export const TENDERS_API_RIGHTS = Object.freeze({
  role: TENDERS_API_ROLE,
  roleLabel: 'Ключ API «Тендеры»',
  admin: false,
  superadmin: false,
  employee: false,
  contractor: false,
  apiKey: true,
  referenceTables: new Set(REFERENCE_TABLES),
  can: (section) => sections.has(section),
})
// Ключу — всегда проверка, без пробного режима.
export const TENDERS_API_MODES = Object.freeze({ write: 'enforce', readReference: 'enforce' })

export const TEXT = Object.freeze({
  query: 'Ключ доступа передаётся только в заголовке X-API-Key (параметр адреса ?key= не принимается)',
  both: 'Укажите либо ключ API (X-API-Key), либо вход пользователя — не оба',
  invalid: 'Неверный ключ доступа (X-API-Key)',
  scope: `${REFUSALS.forbidden_resource}: для API «Тендеры» нужен отдельный ключ с разделом ${TENDERS_SCOPE}`,
  failBlocked: 'Слишком много запросов с неверным ключом — повторите через минуту',
  rate: 'Слишком много запросов по этому ключу — повторите через минуту',
  busy: 'Слишком много одновременных запросов по этому ключу — повторите через несколько секунд',
  off: 'API «Тендеры» недоступен: у сервера нет базы ключей',
})

export function providedKey(request) {
  const raw = request.headers['x-api-key']
  if (raw === undefined || raw === null) return ''
  return String(Array.isArray(raw) ? raw.join(',') : raw).trim()
}
export const hasKeyHeader = (request) => request.headers['x-api-key'] !== undefined

// apiKeys — хранилище ключей (src/lib/apiKeys.js); limiters — authFail, tendersApiRate, tendersApiConcurrent (src/app.js).
export function createTendersApi({ apiKeys, limiters = {} }) {
  // → { ok: true, key, release } | { ok: false, status, code, message, retryAfter?, key? }
  // release — освободить место одновременного запроса (вызвать один раз, после ответа).
  async function admit(request) {
    const refuse = (status, code, message, extra = {}) => ({ ok: false, status, code, message, ...extra })
    if (!apiKeys?.resolveTenders) return refuse(503, DB_UNAVAILABLE, TEXT.off, { retryAfter: 60 })
    const provided = providedKey(request)
    if (!provided) return refuse(401, 'OSP_API_KEY_MISSING', TEXT.invalid)
    const failLimit = limiters.authFail
    if (failLimit?.blocked(request.ip)) return refuse(429, 'OSP_RATE_LIMIT', TEXT.failBlocked, { retryAfter: 60 })
    let found
    try {
      found = await apiKeys.resolveTenders(provided)
    } catch (err) {
      request.log?.error({ code: err?.code || err?.name }, 'tenders api key')
      return refuse(503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, { retryAfter: 60 })
    }
    if (!found) {
      failLimit?.take(request.ip)
      return refuse(401, 'OSP_API_KEY_INVALID', TEXT.invalid)
    }
    if (!found.ok) {
      failLimit?.take(request.ip)
      if (found.reason === 'forbidden_resource') return refuse(403, 'OSP_API_KEY_SCOPE', TEXT.scope, { key: found.key, reason: found.reason })
      return refuse(401, `OSP_API_KEY_${String(found.reason).toUpperCase()}`, REFUSALS[found.reason] || TEXT.invalid, { key: found.key, reason: found.reason })
    }
    const key = found.key
    if (limiters.tendersApiRate && !limiters.tendersApiRate.take(key.limitKey || key.id)) {
      return refuse(429, 'OSP_RATE_LIMIT', TEXT.rate, { retryAfter: 60, key, reason: 'rate_limit' })
    }
    let release = () => {}
    if (limiters.tendersApiConcurrent) {
      const own = limiters.tendersApiConcurrent.acquire(key.limitKey || key.id)
      if (!own) return refuse(429, 'OSP_RATE_LIMIT', TEXT.busy, { retryAfter: 5, key, reason: 'rate_limit' })
      let done = false
      release = () => { if (!done) { done = true; own() } }
    }
    return { ok: true, key, release }
  }

  // Журнал вызовов ключа (osp_private.api_key_calls) — после ответа, без ожидания. resource — «tenders:<что>», до 40 знаков.
  function log(request, reply, { key, resource, reason = null }) {
    if (!key?.id || !apiKeys?.logCall) return
    apiKeys.logCall({
      keyId: key.id,
      resource: `${TENDERS_SCOPE}:${resource}`.slice(0, 40),
      status: reply.statusCode,
      ms: typeof reply.elapsedTime === 'number' ? reply.elapsedTime : null,
      ip: request.ip,
      reason,
    })
  }

  return { admit, log, rights: TENDERS_API_RIGHTS, modes: TENDERS_API_MODES }
}
