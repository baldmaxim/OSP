// Проверка ключа внешнего API «Контрагенты» (/api/counterparties/v1) и журнал вызовов ключа. Ключ — ключ API портала семейства
// counterparties с точным правом маршрута (src/lib/apiKeys.js, resolveCounterparties); ключи расценок, EstiMat и выгрузки заявок
// эти маршруты не открывают, а «Контрагенты» — их.
//
//   const guard = createCounterpartiesGuard({ apiKeys, limiters })   // пределы запросов — limiters.counterpartiesRate и counterpartiesBusy;
//   // загрузка XLSX: { rate: 'counterpartiesImportRate', busy: 'counterpartiesImportBusy' } — свои пределы, чтобы поток чтения и редкие
//   // тяжёлые загрузки не делили одно окно
//   app.route({ method: 'GET', url,
//     config: { access: access.apiKey({ reason, check: guard.check(CP_READ) }) },   // право маршрута; null — любое право семейства (/me)
//     onResponse: guard.log, handler })
//
// check(right) — проверка маршрута (lib/access.js): true — можно в обработчик; false — отказ уже отправлен. Вызвать её можно до чтения тела
// (хук onRequest маршрута с телом, routes/counterpartiesImports.js): проверка запоминается в состоянии запроса (passed), и повторный вызов
// из config.access (preHandler, уже после тела) принимает уже проведённую проверку — ключ не ищется второй раз, место не занимается второй
// раз. Порядок:
//   1. ключа нет в заголовке X-API-Key → 401 OSP_API_KEY_MISSING. Ключ в параметре адреса (?key=) НЕ принимается: адреса попадают
//      в журналы nginx и прокси; параметры адреса для ключа не читаются;
//   2. адрес исчерпал предел неверных ключей (limiters.authFail) → 429 OSP_RATE_LIMIT + Retry-After;
//   3. resolveCounterparties: ключ неизвестен → 401 OSP_API_KEY_INVALID; отозван или удалён → 401 …_REVOKED; срок истёк (по Москве)
//      → 401 …_EXPIRED; другое семейство (расценки, EstiMat, выгрузка заявок, ключ из настроек сервера) или не хватает права →
//      403 OSP_API_KEY_SCOPE; нет базы, таблицы ключей или база не ответила → 503 OSP_UNAVAILABLE + Retry-After. Отказ неверным,
//      отозванным, просроченным или чужим (другого семейства) ключом тратит предел неверных ключей адреса; отказ «не хватает права» у
//      подлинного ключа этого семейства — предел запросов самого ключа (шаг 4): общий предел адреса делят все, кто вводит неверные
//      ключи, cookie и токены, и один ключ без права не должен его выбирать;
//   4. предел запросов на ключ (limiters.counterpartiesRate, как у расценок: 60 в минуту) → 429 OSP_RATE_LIMIT + Retry-After;
//   5. предел одновременных запросов на ключ (limiters.counterpartiesBusy, как у расценок: 2) → 429 OSP_RATE_LIMIT + Retry-After, причина
//      в журнале — busy. Место занимается синхронно после проверки ключа и освобождается по событию «close» ответа: нормальный ответ,
//      ошибка и обрыв клиента — одинаково. Клиент мог уйти, пока шла проверка ключа (await выше): тогда «close» уже был и второго не
//      будет, поэтому после занятия места проверяется reply.raw.destroyed — место освобождается сразу, запрос не выполняется
//      (ответ 499 уходит в закрытый сокет; в журнал вызовов такой запрос не попадает: при сброшенном сокете onResponse не вызывается).
// Тело ошибки — { error: 'текст по-русски', code: 'OSP_…' }, Cache-Control: no-store; Retry-After — у 429 и 503.
//
// Состояние вызова — request.counterparties = { right, key, rows, reason, logged }: key — найденный ключ (после шага 3), rows —
// число элементов в ответе (список — строк, карточка и отчёт — 1, не найдено — 0), reason — причина отказа для журнала. После ответа
// log пишет строку журнала (apiKeys.logCall): resource — код права маршрута (counterparties_read, counterparties_focus_read,
// counterparties_focus_import), у проверки ключа /me — counterparties_me. Неизвестный ключ в журнал не попадает: ему некуда записаться;
// ключа в журнале нет.
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT } from './db.js'
import { REFUSALS, API_RESOURCES, COUNTERPARTIES_SCOPES } from './apiKeys.js'
import { createLease } from './limits.js'

export const ME_RESOURCE = 'counterparties_me'
export const RETRY_AFTER_SECONDS = 60
// Занято не больше двух запросов этого ключа: места освобождаются за доли секунды.
export const BUSY_RETRY_AFTER_SECONDS = 5
const labelOf = (right) => API_RESOURCES.find((r) => r.code === right)?.label ?? right

export const TEXT = Object.freeze({
  missing: 'Ключ доступа не передан: укажите его в заголовке X-API-Key (параметр адреса ?key= не принимается)',
  invalid: 'Неверный ключ доступа (X-API-Key)',
  family: `${REFUSALS.forbidden_resource}: для API «Контрагенты» нужен отдельный ключ с правами «Контрагентов» (расценки, EstiMat и выгрузка заявок его не заменяют)`,
  right: (right) => `${REFUSALS.forbidden_resource}: ключу не хватает права «${labelOf(right)}» (${right})`,
  failBlocked: 'Слишком много запросов с неверным ключом — повторите через минуту',
  rate: 'Слишком много запросов по этому ключу — повторите через минуту',
  aborted: 'Клиент закрыл соединение до ответа',
  busy: 'Предыдущие запросы этого ключа ещё выполняются — повторите позже',
})

// Ответ-ошибка: { error, code }; Retry-After — у 429 и 503; Cache-Control: no-store — как у всех ответов этого API.
export function sendError(reply, status, code, error, retryAfter = null) {
  if (retryAfter) reply.header('retry-after', String(retryAfter))
  return reply.code(status).header('cache-control', 'no-store').send({ error, code })
}

// Ключ — только заголовок X-API-Key. Повтор заголовка склеивается узлом через запятую и ключом быть не может — такое значение
// уйдёт как неверный ключ.
function providedKey(request) {
  const raw = request.headers['x-api-key']
  if (raw === undefined || raw === null) return ''
  return String(Array.isArray(raw) ? raw.join(',') : raw).trim()
}

export function createCounterpartiesGuard({ apiKeys, limiters, rate = 'counterpartiesRate', busy = 'counterpartiesBusy' }) {
  const rateLimiter = limiters[rate]
  const busyLimiter = limiters[busy]
  if (!rateLimiter?.take || !busyLimiter?.acquire) throw new Error(`counterpartiesGuard: нет пределов ${rate} и ${busy}`)
  const check = (right = null) => {
    if (right !== null && !COUNTERPARTIES_SCOPES.includes(right)) throw new Error(`counterpartiesGuard: неизвестное право ${right}`)
    return async (request, reply) => {
      // Проверка уже проведена в onRequest этого же запроса (до чтения тела): та же причина права и тот же ключ.
      if (request.counterparties?.passed === true && request.counterparties.right === right && request.counterparties.key?.id) return true
      request.counterparties = { right, key: null, rows: null, reason: null, logged: false, passed: false }
      const state = request.counterparties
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
        found = await apiKeys.resolveCounterparties(provided, right)
      } catch (err) {
        // Ключ проверить нельзя (нет базы, таблицы ключей, база не ответила): это не «неверный ключ» — клиент может повторить.
        request.log.error({ code: err?.code || err?.name }, 'counterparties key lookup')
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
        state.reason = found.reason
        if (found.reason === 'forbidden_resource' && found.missing === 'right') {
          // Подлинный ключ этого семейства без нужного права: считается в пределе запросов самого ключа, а не общем пределе адреса.
          if (!rateLimiter.take(found.key.limitKey)) {
            state.reason = 'rate_limit'
            sendError(reply, 429, 'OSP_RATE_LIMIT', TEXT.rate, RETRY_AFTER_SECONDS)
          } else {
            sendError(reply, 403, 'OSP_API_KEY_SCOPE', TEXT.right(right))
          }
          return false
        }
        failLimit?.take(request.ip)
        if (found.reason === 'forbidden_resource') sendError(reply, 403, 'OSP_API_KEY_SCOPE', TEXT.family)
        else sendError(reply, 401, `OSP_API_KEY_${String(found.reason).toUpperCase()}`, REFUSALS[found.reason] || TEXT.invalid)
        return false
      }
      if (!rateLimiter.take(found.key.limitKey)) {
        state.reason = 'rate_limit'
        sendError(reply, 429, 'OSP_RATE_LIMIT', TEXT.rate, RETRY_AFTER_SECONDS)
        return false
      }
      const release = busyLimiter.acquire(found.key.limitKey)
      if (!release) {
        state.reason = 'busy'
        sendError(reply, 429, 'OSP_RATE_LIMIT', TEXT.busy, BUSY_RETRY_AFTER_SECONDS)
        return false
      }
      // «close» приходит у любого завершения ответа (в том числе обрыва клиента, когда onResponse не вызывается). Место освобождает аренда
      // (lib/limits.js, createLease): по «close», а если обработчик держит данные запроса (hold) — когда он закончит (done). Так клиент, оборвавший
      // запрос посреди обработки, не освобождает место раньше, чем службу покинули его данные.
      const lease = createLease(release)
      state.lease = lease
      reply.raw.once('close', lease.close)
      // Но клиент мог уйти, пока шла проверка ключа (await выше): «close» уже был, второго не будет — без этой проверки место
      // оставалось бы занятым до перезапуска службы, а два таких обрыва закрывали бы ключ целиком. Занятие места и подписка —
      // синхронно, между ними «close» прийти не может.
      if (reply.raw.destroyed) {
        lease.close()
        sendError(reply, 499, 'OSP_CLIENT_CLOSED', TEXT.aborted)
        return false
      }
      state.passed = true
      return true
    }
  }

  // Правка состояния вызова из обработчика: rows и reason попадут в журнал.
  const note = (request, patch) => { if (request.counterparties) Object.assign(request.counterparties, patch) }

  // onResponse маршрута: строка журнала вызовов ключа. Пишется один раз.
  const log = async (request, reply) => {
    const state = request.counterparties
    if (!state?.key?.id || state.logged) return
    state.logged = true
    apiKeys.logCall({
      keyId: state.key.id, resource: state.right ?? ME_RESOURCE, status: reply.statusCode, rows: state.rows,
      ms: reply.elapsedTime, ip: request.ip, reason: state.reason,
    })
  }

  // Обработчик начинает держать данные запроса (тело файла в памяти): место ключа не освобождается по «close», пока не вызвана возвращённая
  // функция (в finally обработчика). Без места (проверка не прошла) — пустая функция.
  const hold = (request) => {
    const lease = request.counterparties?.lease
    if (!lease) return () => {}
    lease.hold()
    return () => lease.done()
  }

  // Строка журнала сейчас, без ответа: запрос оборван службой (срок передачи тела), onResponse не будет. Пишется один раз, как log.
  const logNow = (request, status) => {
    const state = request.counterparties
    if (!state?.key?.id || state.logged) return
    state.logged = true
    apiKeys.logCall({ keyId: state.key.id, resource: state.right ?? ME_RESOURCE, status, rows: state.rows, ms: null, ip: request.ip, reason: state.reason })
  }

  return { check, note, log, hold, logNow }
}
