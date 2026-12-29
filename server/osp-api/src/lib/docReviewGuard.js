// Проверка ключа API выгрузки заявок ДП/ДС (ТЗ «API выгрузки заявок ДП/ДС», п. 3, 4.8 и 7.2) и журнал вызовов ключа.
// Ключ программы на ПК — ключ API портала с единственным разделом doc_review (src/lib/apiKeys.js, resolveDocReview).
//
//   const guard = createDocReviewGuard({ config, apiKeys, limiters })
//   app.route({ method: 'GET', url, exposeHeadRoute: false,
//     config: { access: access.apiKey({ reason, check: guard.check('index') }) },   // call — из DOC_REVIEW_CALLS
//     onResponse: guard.log, handler })
//
// check(call) — проверка маршрута (lib/access.js): true — можно в обработчик; false — отказ уже отправлен. Один раз на запрос: маршрут
// записи журнала вызывает ту же проверку в onRequest (до чтения тела), и повторный вызов из config.access берёт прежний итог — предел
// запросов ключа второй раз не тратится, ключ второй раз не ищется. Порядок:
//   1. выгрузка выключена (config.docReview.enabled, OSP_DOC_REVIEW) → 503 OSP_UNAVAILABLE + Retry-After: ключ не читается; так же у
//      вызовов analysis_*, когда выключен «ИИ-анализ» (config.docCheckAi.enabled, OSP_DOC_CHECK_AI);
//   2. ключа нет в заголовке X-API-Key → 401 OSP_API_KEY_MISSING. Ключ в параметре адреса (?key=) НЕ принимается: адреса
//      попадают в журналы nginx и прокси. Параметры адреса не читаются вовсе, ни ключ, ни адрес в журнал службы не пишутся;
//   3. адрес исчерпал предел неверных ключей (limiters.authFail, как у API расценок) → 429 OSP_RATE_LIMIT + Retry-After;
//   4. resolveDocReview: ключ неизвестен → 401 OSP_API_KEY_INVALID; отозван или удалён → 401 …_REVOKED; срок истёк → 401 …_EXPIRED
//      (…_REMOVED — если хранилище вернёт такую причину); ключ другого вида (расценки, EstiMat, ключ из настроек сервера) →
//      403 OSP_API_KEY_SCOPE; нет базы, таблицы ключей или база не ответила → 503 OSP_UNAVAILABLE + Retry-After. Каждый отказ
//      неверным или чужим ключом тратит предел неверных ключей адреса;
//   5. предел запросов на ключ (limiters.docReviewRate) → 429 OSP_RATE_LIMIT + Retry-After.
// Тело ошибки — { error: 'текст по-русски', code: 'OSP_…' } (ТЗ, п. 4.8); тексты отказов ключа — REFUSALS (lib/apiKeys.js).
//
// Состояние вызова — request.docReview = { call, key, rows, reason }: key — найденный ключ (после шага 4), rows — число элементов
// в ответе (индекс — элементов, пакет — 1, не найдено — 0), reason — причина отказа для журнала. Обработчик правит rows и reason
// сам (note). После ответа log пишет строку журнала вызовов ключа (apiKeys.logCall): resource = doc_review:<call>, код ответа,
// rows, время, адрес клиента, reason. Неизвестный ключ в журнал не попадает — ему некуда записаться. Ключа в журнале нет.
// Журнал не задерживает ответ и при барьере записи не пишется (lib/apiKeys.js).
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT } from './db.js'
import { REFUSALS, DOC_REVIEW_SCOPE } from './apiKeys.js'

// processing_put, processing_get, processing_list — запись и чтение журнала обработки ИИ (lib/docReviewProcessing.js).
// message_put и file_put — сообщение в обсуждение карточки заявки и черновик его вложения (lib/docReviewMessages.js); md_put —
// «.md» к PDF заявки (lib/docCheckMd.js); analysis_* — «ИИ-анализ» (routes/docReviewAnalysis.js), у них есть ещё свой выключатель.
export const DOC_REVIEW_CALLS = Object.freeze(['me', 'index', 'request', 'contract', 'file', 'processing_put', 'processing_get', 'processing_list',
  'message_put', 'file_put', 'md_put', 'analysis_queue', 'analysis_claim', 'analysis_file', 'analysis_result', 'analysis_failure'])
export const callResource = (call) => `doc_review:${call}`
// Сколько секунд просить подождать при отказе «слишком часто» и «недоступно»: окно предела — минута.
export const RETRY_AFTER_SECONDS = 60
// Предел одновременных скачиваний (limiters.docReviewDownloads) освобождается, как только кончается одно из них: просить подождать
// минуту незачем.
export const DOWNLOAD_RETRY_AFTER_SECONDS = 10

export const TEXT = Object.freeze({
  off: 'Выгрузка заявок выключена на сервере',
  analysisOff: 'ИИ-анализ выключен на сервере',
  missing: 'Ключ доступа не передан: укажите его в заголовке X-API-Key (параметр адреса ?key= не принимается)',
  invalid: 'Неверный ключ доступа (X-API-Key)',
  scope: `${REFUSALS.forbidden_resource}: для выгрузки заявок на проверку ДП/ДС нужен отдельный ключ с разделом ${DOC_REVIEW_SCOPE}`,
  failBlocked: 'Слишком много запросов с неверным ключом — повторите через минуту',
  rate: 'Слишком много запросов по этому ключу — повторите через минуту',
  downloads: 'Слишком много одновременных скачиваний по этому ключу — повторите, когда закончатся начатые',
})

// Ответ-ошибка по ТЗ, п. 4.8: { error, code }; Retry-After — у 429 и 503. Cache-Control: no-store — как у всех ответов выгрузки.
export function sendError(reply, status, code, error, retryAfter = null) {
  if (retryAfter) reply.header('retry-after', String(retryAfter))
  return reply.code(status).header('cache-control', 'no-store').send({ error, code })
}

// Ключ — только заголовок X-API-Key. Параметры адреса не разбираются. Повтор заголовка склеивается узлом через запятую и
// ключом быть не может — такое значение уйдёт как неверный ключ.
function providedKey(request) {
  const raw = request.headers['x-api-key']
  if (raw === undefined || raw === null) return ''
  return String(Array.isArray(raw) ? raw.join(',') : raw).trim()
}

export function createDocReviewGuard({ config, apiKeys, limiters }) {
  const enabled = () => config.docReview?.enabled === true

  const check = (call) => async (request, reply) => {
    if (request.docReview?.call === call && typeof request.docReview.passed === 'boolean') return request.docReview.passed
    request.docReview = { call, key: null, rows: null, reason: null, logged: false, passed: null }
    const state = request.docReview
    state.passed = await verify(request, reply, state)
    return state.passed
  }

  const verify = async (request, reply, state) => {
    if (!enabled()) {
      sendError(reply, 503, DB_UNAVAILABLE, TEXT.off, RETRY_AFTER_SECONDS)
      return false
    }
    if (state.call.startsWith('analysis_') && config.docCheckAi?.enabled !== true) {
      sendError(reply, 503, DB_UNAVAILABLE, TEXT.analysisOff, RETRY_AFTER_SECONDS)
      return false
    }
    const provided = providedKey(request)
    if (!provided) {
      sendError(reply, 401, 'OSP_API_KEY_MISSING', TEXT.missing)
      return false
    }
    // Неизвестный ключ — запрос к базе: с одного адреса не больше лимита неверных ключей (authFailPerIp), иначе поток случайных
    // ключей занимал бы подключения службы к базе.
    const failLimit = limiters.authFail
    if (failLimit?.blocked(request.ip)) {
      sendError(reply, 429, 'OSP_RATE_LIMIT', TEXT.failBlocked, RETRY_AFTER_SECONDS)
      return false
    }
    let found
    try {
      found = await apiKeys.resolveDocReview(provided)
    } catch (err) {
      // Ключ проверить нельзя (нет базы, таблицы ключей, база не ответила): это не «неверный ключ» — клиент может повторить.
      request.log.error({ code: err?.code || err?.name }, 'doc-review key lookup')
      sendError(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
      return false
    }
    if (!found) {
      failLimit?.take(request.ip)
      sendError(reply, 401, 'OSP_API_KEY_INVALID', TEXT.invalid)
      return false
    }
    state.key = found.key
    if (!found.ok) {
      failLimit?.take(request.ip)
      state.reason = found.reason
      if (found.reason === 'forbidden_resource') sendError(reply, 403, 'OSP_API_KEY_SCOPE', TEXT.scope)
      else sendError(reply, 401, `OSP_API_KEY_${found.reason.toUpperCase()}`, REFUSALS[found.reason] || TEXT.invalid)
      return false
    }
    if (!limiters.docReviewRate.take(found.key.limitKey)) {
      state.reason = 'rate_limit'
      sendError(reply, 429, 'OSP_RATE_LIMIT', TEXT.rate, RETRY_AFTER_SECONDS)
      return false
    }
    return true
  }

  // Правка состояния вызова из обработчика: rows и reason попадут в журнал.
  const note = (request, patch) => { if (request.docReview) Object.assign(request.docReview, patch) }

  // onResponse маршрута: строка журнала вызовов ключа. Пишется один раз: обрыв скачивания (logAborted) и конец ответа не повторяются.
  const log = async (request, reply) => {
    const state = request.docReview
    if (!state?.key?.id || state.logged) return
    state.logged = true
    apiKeys.logCall({
      keyId: state.key.id, resource: callResource(state.call), status: state.status ?? reply.statusCode, rows: state.rows,
      ms: reply.elapsedTime, ip: request.ip, reason: state.reason,
    })
  }

  // Клиент оборвал скачивание, не дочитав ответ: onResponse у Fastify при этом не вызывается. Строка журнала — с кодом начатого ответа
  // (200 или 206) и причиной aborted: администратор видит, что файл не доставлен целиком.
  const logAborted = (request, reply) => {
    if (!request.docReview || request.docReview.logged) return
    // Заголовки ещё не ушли — ответа не было вовсе: 499 («клиент закрыл соединение», как у nginx), а не код по умолчанию.
    note(request, { reason: 'aborted', status: reply.raw.headersSent ? null : 499 })
    return log(request, reply)
  }

  return { check, note, log, logAborted, enabled }
}
