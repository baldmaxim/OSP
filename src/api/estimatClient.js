// Внутренний API живых ВОР EstiMat. Транспорт/сессия передаются извне.
// Никаких межсистемных ключей, прямого EstiMat или произвольных S3 ключей.
const BASE = '/api/estimat'
const safeCode = value => typeof value === 'string' && /^[a-zA-Z0-9_:-]{1,80}$/.test(value) ? value : null
const safeDetails = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const out = {}
  for (const key of ['currentContentToken', 'expectedContentToken', 'currentTargetVersion', 'expectedTargetVersion',
    'currentEstimateVersion', 'publicationError', 'reason', 'retryAfter']) {
    if (typeof value[key] === 'string' && value[key].length <= 160 || Number.isFinite(value[key]) || value[key] === null) out[key] = value[key]
  }
  // Номер строки листа «КП» из отказа unsupported_content — только целое ≥ 1 (иначе поле не передаётся).
  if (Number.isSafeInteger(value.kpRow) && value.kpRow >= 1) out.kpRow = value.kpRow
  return out
}
export const ESTIMAT_ERROR_TEXT = {
  no_schema: 'Живые ВОР недоступны на этом сервере', not_configured: 'Связь с EstiMat не настроена',
  config_invalid: 'Ошибка настройки интеграции EstiMat', integration_disabled: 'Интеграция отключена',
  read_only: 'Сайт работает только на чтение', forbidden: 'Недостаточно прав',
  not_found: 'Тендер, связь или выпуск не найдены', conflict: 'Состояние изменилось. Проверьте данные заново',
  state_conflict: 'Состав ВОР изменился. Проверьте данные заново',
  source_changed: 'Состав ВОР изменился. Проверьте данные заново',
  target_changed: 'Связь или версия ВОР изменилась. Проверьте данные заново',
  stale: 'Данные не актуализированы. Проверьте источник',
  source_unavailable: 'Источник EstiMat недоступен', selection_unknown: 'Отбор ВОР неизвестен',
  too_large: 'Выпуск слишком большой для обработки', too_many: 'Слишком много позиций для публикации',
  empty: 'Пустой выпуск нельзя опубликовать', bid_position_limits: 'Позиции не соответствуют ограничениям кабинета',
  invalid: 'Неверные данные запроса', rate_limited: 'Слишком часто — повторите позже',
  estimat_unavailable: 'EstiMat временно недоступен', db_error: 'Не удалось прочитать или сохранить данные',
  // Выпуск из книги EstiMat (getVorBook).
  unsupported_content: 'Состав нельзя сохранить без искажения',
  book_too_heavy: 'Книга EstiMat слишком тяжела для кабинета подрядчика — разделите ВОР в EstiMat',
  book_not_in_api: 'EstiMat пока не отдаёт книгу ВОР — выпуск недоступен',
  verification_failed: 'Не удалось проверить книгу EstiMat — повторите позже',
  release_busy: 'Формируется другой выпуск — повторите позже',
  release_deadline: 'Не хватило времени сформировать выпуск — повторите позже',
  source_too_large: 'Книга или состав EstiMat больше допустимого предела — разделите ВОР в EstiMat',
}
// Причины отказа unsupported_content (details.reason) — наименование работы, которое читатель кабинета пропускает.
const KP_REASON_TEXT = {
  total_word: 'начинается с «Итого» или «Всего»', digits_only: 'только цифры', header_word: 'содержит слово «наименование»',
}
// «Строка N листа «КП»…» — только при целом kpRow ≥ 1 и известной причине; иначе общий текст отказа.
function unsupportedContentText(details) {
  const reason = typeof details?.reason === 'string' && Object.hasOwn(KP_REASON_TEXT, details.reason) ? KP_REASON_TEXT[details.reason] : null
  if (!reason || !Number.isSafeInteger(details.kpRow) || details.kpRow < 1) return ESTIMAT_ERROR_TEXT.unsupported_content
  return `Строка ${details.kpRow} листа «КП»: наименование не читается кабинетом подрядчика (${reason}) — измените его в EstiMat`
}
// Срок, который назвал EstiMat: целые секунды 1…120 (контракт); иное — текст без срока.
const retrySeconds = details => Number.isSafeInteger(details?.retryAfter) && details.retryAfter >= 1 && details.retryAfter <= 120 ? details.retryAfter : null
function errorText(status, code, details) {
  if (code === 'unsupported_content') return unsupportedContentText(details)
  if (code === 'estimat_unavailable' && retrySeconds(details)) return `EstiMat временно недоступен — повторите через ${retrySeconds(details)} с`
  return (code && Object.hasOwn(ESTIMAT_ERROR_TEXT, code) && ESTIMAT_ERROR_TEXT[code]) || (status === 409 ? ESTIMAT_ERROR_TEXT.conflict :
    status === 403 ? ESTIMAT_ERROR_TEXT.forbidden : status === 429 ? ESTIMAT_ERROR_TEXT.rate_limited :
      status === 401 ? 'Сессия завершилась. Войдите снова' : status === 0 ? 'Не удалось связаться с сервером' :
        status === 404 && !code ? ESTIMAT_ERROR_TEXT.no_schema : 'Не удалось выполнить операцию EstiMat')
}
function failure(status, body) {
  const code = safeCode(body?.code)
  const details = safeDetails(body?.details)
  const error = new Error(errorText(status, code, details))
  error.status = status
  error.code = code
  error.details = details
  error.unavailable = status === 0 || (status === 404 && !code) || [502, 504].includes(status) ||
    ['no_schema', 'not_configured', 'integration_disabled', 'estimat_unavailable'].includes(code)
  return error
}
const id = value => encodeURIComponent(String(value))
const query = values => {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
  return params.size ? '?' + params.toString() : ''
}

export function createEstimatClient({ fetchImpl, getToken = async () => null }) {
  async function call(path, { method = 'GET', body, signal, idempotencyKey } = {}) {
    const headers = body === undefined ? {} : { 'content-type': 'application/json' }
    let token = null
    try { token = await getToken() } catch { /* свой вход: cookie */ }
    if (signal?.aborted) throw new DOMException('Запрос отменён', 'AbortError')
    if (token) headers.authorization = `Bearer ${token}`
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
    let res
    try {
      res = await fetchImpl(BASE + path, {
        method, headers, signal, credentials: 'same-origin',
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') throw err
      throw failure(0, null)
    }
    let data = null
    try { data = await res.json() } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') throw err
    }
    if (!res.ok) throw failure(res.status, data)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw failure(404, null)
    return data
  }
  const post = (path, body = {}, options = {}) => call(path, { ...options, method: 'POST', body })
  const link = linkId => `/links/${id(linkId)}`
  const release = releaseId => `/releases/${id(releaseId)}`
  const tender = tenderId => `/tenders/${id(tenderId)}/live`
  const binding = objectId => `/admin/bindings/${id(objectId)}`
  return {
    summary: (tenderId, options) => call(tender(tenderId), options),
    detail: (linkId, { baseline = 'ack', signal } = {}) => call(link(linkId) + '/live' + query({ baseline }), { signal }),
    refresh: (tenderId, options) => post(tender(tenderId) + '/refresh', {}, options),
    unlink: (linkId, expectedTargetVersion, options) => post(link(linkId) + '/unlink', { expectedTargetVersion }, options),
    acknowledge: (linkId, expectedContentToken, options) => post(link(linkId) + '/acknowledge', { expectedContentToken }, options),
    createRelease: (linkId, { expectedContentToken, batchId } = {}, { idempotencyKey, signal } = {}) =>
      post(link(linkId) + '/releases', { expectedContentToken, ...(batchId ? { batchId } : {}) }, { idempotencyKey, signal }),
    downloadRelease: (releaseId, options) => call(release(releaseId) + '/download', options),
    publish: (releaseId, expectedTargetVersion, options) => post(release(releaseId) + '/publish', { expectedTargetVersion }, options),
    loadEstimate: (releaseId, { expectedTargetVersion, estimateName, expectedEstimateVersion }, options) =>
      post(release(releaseId) + '/load-estimate', { expectedTargetVersion, ...(estimateName ? { estimateName } : {}), expectedEstimateVersion }, options),
    status: options => call('/status', options),
    projects: ({ objectId, q, signal } = {}) => call('/admin/projects' + query({ objectId, q }), { signal }),
    setBinding: (objectId, projectId, options) => call(binding(objectId), { ...options, method: 'PUT', body: { projectId } }),
    deleteBinding: (objectId, options) => call(binding(objectId), { ...options, method: 'DELETE', body: {} }),
    setLive: (objectId, liveEnabled, options) => call(binding(objectId) + '/live', { ...options, method: 'PATCH', body: { liveEnabled } }),
    notifications: ({ cursor, signal } = {}) => call('/notifications' + query({ cursor }), { signal }),
  }
}
