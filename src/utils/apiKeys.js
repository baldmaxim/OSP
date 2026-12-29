// Ключи API для смежных систем — подписи и проверки вкладки «Доступ к API» («Администрирование»). Без React и сети
// (tests/tender/api-keys.test.mjs). Права, ресурсы и отказы задаёт сервер (server/osp-api/src/lib/apiKeys.js).

export const KEY_STATUS = {
  active: { label: 'Действует', tone: 'ok' },
  expired: { label: 'Срок истёк', tone: 'warn' },
  revoked: { label: 'Отозван', tone: 'off' },
  removed: { label: 'Убран с сервера', tone: 'off' },
}

// Причины отказа в журнале вызовов (поле reason) — как пишет сервер.
export const CALL_REASONS = {
  revoked: 'ключ отозван',
  expired: 'срок ключа истёк',
  removed: 'ключ убран из настроек сервера',
  rate_limit: 'превышен предел частоты запросов',
  busy: 'превышен предел одновременных запросов',
  forbidden_resource: 'ресурс ключу не открыт',
  unknown_resource: 'нет такого ресурса',
  bad_param: 'неверный параметр запроса',
  not_found: 'запись не найдена или вне охвата ключа',
  // Выгрузка заявок на ПК (файлы, server/osp-api/src/routes/docReview.js).
  file_changed: 'файл в хранилище изменён после загрузки',
  file_missing: 'файла нет в хранилище',
  range: 'диапазон вне файла',
  download_limit: 'превышен предел одновременных скачиваний',
  storage_unavailable: 'хранилище файлов недоступно',
  storage_mismatch: 'хранилище отдало не то, что просили',
  aborted: 'скачивание оборвано',
  // Загрузка выгрузки «Контур.Фокус» (server/osp-api/src/routes/counterpartiesImports.js, API «Контрагенты»).
  import_disabled: 'приём выгрузок выключен на сервере',
  read_only: 'идёт перенос данных, запись недоступна',
  schema_missing: 'на сервере не применены миграции',
  quota: 'очередь заданий заполнена',
  conflict: 'ключ повтора уже использован с другими данными',
  too_large: 'файл больше допустимого размера',
  body_budget: 'сервер занят приёмом других файлов',
  body_timeout: 'файл не передан в срок',
  db_busy: 'база занята другими операциями',
  key_changed: 'ключ изменён или отозван во время загрузки',
  // Журнал обработки ИИ выгрузки заявок (server/osp-api/src/routes/docReview.js, PUT …/processing/{corpusHash}).
  processing_conflict: 'недопустимый переход состояния обработки',
  processing_stale: 'событие обработки запоздало',
  // Сообщение в обсуждение карточки заявки (PUT …/messages/{messageId}).
  message_conflict: 'ID сообщения уже занят другим текстом',
  request_deleted: 'заявка удалена, обсуждение только для чтения',
  file_conflict: 'ID файла уже занят другим файлом',
  file_unavailable: 'вложение недоступно: нет файла, чужой или уже отправлен',
  upload_limit: 'превышен предел одновременных загрузок',
  commit_uncertain: 'не подтверждено, принято ли задание',
  user_invalid: 'учётная запись сотрудника не найдена или отключена',
}

// Ресурс вызова в журнале: «health» и «other» пишет API расценок, «doc_review:<вызов>» — выгрузка заявок, код права
// «counterparties_…» — внешний API «Контрагенты» (у проверки ключа — «counterparties_me»; подписи прав — из списка ресурсов сервера).
export const CALL_RESOURCES = {
  health: 'проверка ключа',
  other: 'другой адрес',
  counterparties_me: 'Контрагенты: проверка ключа',
  'doc_review:me': 'выгрузка: проверка ключа',
  'doc_review:index': 'выгрузка: индекс',
  'doc_review:request': 'выгрузка: заявка',
  'doc_review:contract': 'выгрузка: запись реестра',
  'doc_review:file': 'выгрузка: файл',
  'doc_review:processing_put': 'выгрузка: запись журнала обработки',
  'doc_review:processing_get': 'выгрузка: журнал обработки заявки',
  'doc_review:processing_list': 'выгрузка: сводка журнала обработки',
  'doc_review:message_put': 'выгрузка: сообщение в обсуждение',
  'doc_review:file_put': 'выгрузка: вложение для сообщения',
  'doc_review:md_put': 'выгрузка: текст .md к файлу',
  'doc_review:analysis_queue': 'ИИ-анализ: очередь заданий',
  'doc_review:analysis_claim': 'ИИ-анализ: захват задания',
  'doc_review:analysis_file': 'ИИ-анализ: файл результата',
  'doc_review:analysis_result': 'ИИ-анализ: результат',
  'doc_review:analysis_failure': 'ИИ-анализ: сбой',
}

export const NAME_MAX = 200
export const NOTE_MAX = 1000
export const ESTIMAT_SCOPE = 'estimat'
export const DOC_REVIEW_SCOPE = 'doc_review'
// Внешние API «Тендеры» и «Заявки на ДС»: служебный ключ без учётки (сервер: SERVICE_SCOPES в lib/apiKeys.js, lib/serviceApi.js).
export const TENDERS_SCOPE = 'tenders'
export const DC_REQUESTS_SCOPE = 'dc_requests'
export const SERVICE_SCOPES = [TENDERS_SCOPE, DC_REQUESTS_SCOPE]
// Клиентский ключ «Заявки на ДС: только создание»: свои адреса, без шлюза данных (сервер: CLIENT_SCOPES, lib/dcRequestsCreateApi.js).
export const DC_REQUESTS_CREATE_SCOPE = 'dc_requests_create'
export const CLIENT_SCOPES = [DC_REQUESTS_CREATE_SCOPE]
// Отдельные виды ключа: право одно, расценки с ними не сочетаются (сервер: DEDICATED_SCOPES в lib/apiKeys.js).
export const DEDICATED_SCOPES = [ESTIMAT_SCOPE, DOC_REVIEW_SCOPE, ...SERVICE_SCOPES, ...CLIENT_SCOPES]
// Семейство «Контрагенты» (внешний API /api/counterparties/v1): любое непустое подмножество трёх прав, с другими семействами
// не смешивается (сервер: COUNTERPARTIES_SCOPES в lib/apiKeys.js).
export const COUNTERPARTIES_KIND = 'counterparties'
export const COUNTERPARTIES_SCOPES = ['counterparties_read', 'counterparties_focus_read', 'counterparties_focus_import']
export const hasEstimatScope = (scopes) => Array.isArray(scopes) && scopes.includes(ESTIMAT_SCOPE)
export const hasDocReviewScope = (scopes) => Array.isArray(scopes) && scopes.includes(DOC_REVIEW_SCOPE)
export const hasDedicatedScope = (scopes) => Array.isArray(scopes) && scopes.some((s) => DEDICATED_SCOPES.includes(s))
export const hasCounterpartiesScope = (scopes) => Array.isArray(scopes) && scopes.some((s) => COUNTERPARTIES_SCOPES.includes(s))
// Тип одного права: 'estimat' | 'doc_review' | 'tenders' | 'counterparties' | 'rates'.
export const kindOfScope = (code) => (DEDICATED_SCOPES.includes(code) ? code : COUNTERPARTIES_SCOPES.includes(code) ? COUNTERPARTIES_KIND : 'rates')
// Тип ключа по правам: 'estimat' | 'doc_review' | 'tenders' | 'counterparties' | 'rates' (в том числе пустой набор формы). У смешанного набора
// (его отклонит проверка формы и сервер) отдельный вид важнее «Контрагентов», «Контрагенты» — расценок.
export const scopeKind = (scopes) => DEDICATED_SCOPES.find((s) => Array.isArray(scopes) && scopes.includes(s))
  || (hasCounterpartiesScope(scopes) ? COUNTERPARTIES_KIND : 'rates')
// Подписи типов ключа для списка.
export const KIND_LABELS = {
  rates: 'Расценки',
  [ESTIMAT_SCOPE]: 'EstiMat',
  [DOC_REVIEW_SCOPE]: 'Выгрузка заявок ДП/ДС',
  [TENDERS_SCOPE]: 'Тендеры',
  [DC_REQUESTS_SCOPE]: 'Заявки на ДС',
  [DC_REQUESTS_CREATE_SCOPE]: 'Заявки на ДС: создание',
  [COUNTERPARTIES_KIND]: 'Контрагенты',
}
export const kindLabel = (scopes) => KIND_LABELS[scopeKind(scopes)] || ''

// Пределы ключа по типу (сервер: ratesPerKey и ratesConcurrentPerKey, counterpartiesPerKey и counterpartiesConcurrentPerKey в lib/limits.js;
// для выгрузки — ТЗ, п. 4.8).
export const KEY_LIMITS = {
  rates: 'не чаще 60 запросов в минуту, до 2 запросов одновременно',
  [DOC_REVIEW_SCOPE]: 'до 300 запросов в минуту, до 4 скачиваний одновременно',
  [TENDERS_SCOPE]: 'до 600 запросов в минуту, до 8 запросов одновременно',
  [DC_REQUESTS_SCOPE]: 'до 600 запросов в минуту, до 8 запросов одновременно',
  [DC_REQUESTS_CREATE_SCOPE]: 'не чаще 60 запросов в минуту, до 2 запросов одновременно',
  [COUNTERPARTIES_KIND]: 'не чаще 60 запросов в минуту, до 2 запросов одновременно',
}
export const keyLimits = (scopes) => KEY_LIMITS[scopeKind(scopes)] || ''

// Выбор типа возможен только при выпуске нового ключа; при правке уже выданного меняются
// только права внутри его семейства (расценки или «Контрагенты»). У отдельных ключей (EstiMat, выгрузка заявок, «Тендеры», «Заявки на ДС») права фиксированы.
export function scopeChoiceAllowed(scopes, code, key = null) {
  const dedicated = DEDICATED_SCOPES.includes(code)
  if (key) return !dedicated && kindOfScope(code) === scopeKind(key.scopes) && !hasDedicatedScope(key.scopes)
  if (scopes.includes(code)) return true
  return dedicated ? scopes.length === 0 : scopes.every((s) => kindOfScope(s) === kindOfScope(code))
}

const MIXED_SCOPES = 'Права ключа не смешиваются: расценки, EstiMat, выгрузка заявок, «Тендеры», «Заявки на ДС» (полный доступ и только создание) и «Контрагенты» — отдельные типы ключей'

function scopeError(scopes, originalScopes) {
  if (hasDedicatedScope(scopes) && scopes.length !== 1) return MIXED_SCOPES
  if (new Set(scopes.map(kindOfScope)).size > 1) return MIXED_SCOPES
  if (originalScopes && scopeKind(originalScopes) !== scopeKind(scopes)) {
    return 'Тип ключа нельзя менять: отзовите прежний и выпустите новый'
  }
  return ''
}

const pad = (n) => String(n).padStart(2, '0')

export function formatDate(iso) {
  if (!iso) return '—'
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '—'
}

export function formatDateTime(iso) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export const resourceLabel = (resources, code) => resources.find((r) => r.code === code)?.label || code
// Запись раздела, который открывает ключ: у ключа расценок — первая из его прав, у отдельных — единственная.
export const keyResource = (resources, scopes) => resources.find((r) => r.code === scopes?.[0]) || null
// Подпись ресурса вызова в журнале.
// Служебные ключи пишут «<раздел>:<таблица>», «<раздел>:rpc/<функция>», «<раздел>:files:<действие>», «<раздел>:me»; раздел — tenders или
// dc_requests. Клиентский — «dc_requests_create:<адрес>» и «…:files:<действие>».
const CLIENT_CALLS = { requests: 'новая заявка', objects: 'список объектов', counterparties: 'список контрагентов', files: 'файлы' }
const serviceCallText = (resource) => {
  const scope = typeof resource === 'string' ? [...SERVICE_SCOPES, ...CLIENT_SCOPES].find((s) => resource.startsWith(`${s}:`)) : null
  if (!scope) return ''
  const what = resource.slice(scope.length + 1)
  if (what === 'me') return `${KIND_LABELS[scope]}: проверка ключа`
  if (what.startsWith('files:')) return `${KIND_LABELS[scope]}: файлы — ${what.slice(6) || 'действие'}`
  return `${KIND_LABELS[scope]}: ${(CLIENT_SCOPES.includes(scope) && CLIENT_CALLS[what]) || what}`
}
export const callResourceText = (resources, resource) => CALL_RESOURCES[resource] || serviceCallText(resource) || resourceLabel(resources, resource)

export function callReasonText(call) {
  if (call.reason && CALL_REASONS[call.reason]) return CALL_REASONS[call.reason]
  if (call.status >= 500) return 'ошибка сервера'
  return ''
}

// Форма выпуска и правки → текст ошибки или ''. today — «ГГГГ-ММ-ДД» по Москве (отдаёт сервер).
export function keyFormError({ name, scopes, expiresOn }, today, { scopesRequired = true, originalScopes = null } = {}) {
  if (!String(name || '').trim()) return 'Укажите название — по нему ключ узнают в списке и журнале'
  if (String(name).trim().length > NAME_MAX) return `Название — не длиннее ${NAME_MAX} знаков`
  if (scopesRequired && (!scopes || scopes.length === 0)) return 'Отметьте хотя бы одно право'
  if (scopesRequired) {
    const problem = scopeError(scopes, originalScopes)
    if (problem) return problem
  }
  if (expiresOn && today && expiresOn < today) return 'Срок действия — сегодня или позже'
  return ''
}

// Только изменённые поля формы правки: сервер не трогает остальное.
export function keyPatch(key, form, { accessEditable }) {
  const patch = {}
  const name = form.name.trim()
  if (name !== key.name) patch.name = name
  const note = form.note.trim()
  if (note !== (key.note || '')) patch.note = note || null
  if (accessEditable) {
    const problem = scopeError(form.scopes, key.scopes)
    if (problem) throw new Error(problem)
    const scopes = [...form.scopes].sort()
    if (scopes.join(',') !== [...key.scopes].sort().join(',')) patch.scopes = form.scopes
    if ((form.expiresOn || null) !== (key.expiresOn || null)) patch.expiresOn = form.expiresOn || null
  }
  return patch
}

// Права и срок меняются только у выпущенного в портале и не отозванного ключа.
export const accessEditable = (key) => key.source === 'portal' && key.status !== 'revoked'

// Адреса проверки и примера берёт из записи раздела (checkPath, examplePath — отдаёт сервер).
export const checkUrl = (origin, resource) => `${origin}${resource?.checkPath || ''}`
export const exampleUrl = (origin, resource) => `${origin}${resource?.examplePath || ''}`

// Пример запроса для того, кому выдают ключ (адрес портала — тот, где открыт раздел). resource — запись из списка
// ресурсов сервера: расценки, выгрузка заявок, «Тендеры», «Заявки на ДС» и «Контрагенты» передают ключ в X-API-Key, EstiMat — по своему контракту.
// В примерах EstiMat, выгрузки заявок, «Тендеров», «Заявок на ДС» и «Контрагентов» настоящего ключа нет, только заполнитель (ТЗ выгрузки, п. 3).
export function curlExample(origin, resource, secret = '<ключ>') {
  // Выгрузка заявок, служебные и клиентский ключи и «Контрагенты»: ключ только в заголовке, в примере — заполнитель.
  if (resource?.code === DOC_REVIEW_SCOPE || SERVICE_SCOPES.includes(resource?.code) || CLIENT_SCOPES.includes(resource?.code) || COUNTERPARTIES_SCOPES.includes(resource?.code)) {
    return `curl -H "X-API-Key: <ключ>" "${exampleUrl(origin, resource)}"`
  }
  if (resource?.code === ESTIMAT_SCOPE) {
    // Входящий контракт, активируется на пилоте отдельно; в примере только заполнители, не настоящий ключ или sub.
    return `curl -H "Authorization: Bearer <ключ>" -H "X-Actor-Kc-Sub: <UUID-пользователя>" "${exampleUrl(origin, resource)}"`
  }
  return `curl -H "X-API-Key: ${secret}" "${exampleUrl(origin, resource)}"`
}

export function usageText(key) {
  if (!key.callsDay) return key.lastUsedAt ? 'за сутки — 0' : 'не использовался'
  return `${key.callsDay} за сутки`
}
