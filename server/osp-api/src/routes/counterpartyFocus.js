// Внутренний API «Контур.Фокус» для сотрудников нового портала: отчёт карточки контрагента и массовый импорт выгрузки XLSX из реестра
// (этап 3 «Контур.Фокус», план ред. 5, §1, §2 п. 5, §6 п. 1, 3, 4). Префикс /api/counterparty-focus; вход — сессия сотрудника в cookie (пароль ОСП или
// СУ-10), защита записи — X-OSP-CSRF (lib/principal.js); ключей API, токенов и открытых адресов здесь нет. Очередь, воркер и весь SQL заданий
// общие с внешним API (lib/focusImportStore.js, app.focusImport): задание сотрудника отличается только владельцем. Контракт для клиента —
// src/api/counterpartyFocusClient.js, документация — docs/COUNTERPARTIES_API.md («Внутренний API портала»).
//
//   GET  /cards/:id[?version=&texts=1] — право «Контрагенты: просмотр»: 200 { id, version, state: ready | empty | no-inn, report } или, если version совпала с
//                                    текущей отметкой строки, 200 { id, version, unchanged: true } (только метаданные); 404 OSP_NOT_FOUND — карточки нет
//                                    или она удалена. «Тендеры» и прочие разделы без права на «Контрагентов» отчёта не получают (справочные поля они читают
//                                    обычным шлюзом /api/db): 403. У отчёта тяжелее 1 МБ без texts=1 у дел нет инстанций и аннотаций
//                                    (report.details.caseTextsOmitted).
//   GET  /cards                    — право «Контрагенты: просмотр»: 200 { ids: [UUID, …] } — карточки, у которых есть отчёт (state: ready): число и фильтр «Сверка
//                                    Контур Фокус» реестра. Ни значений отчёта, ни дат, ни реквизитов; параметров нет.
//   POST /imports                  — право «Контрагенты: изменение» (свежее, не из кэша): тело — один XLSX; заголовки X-Focus-File-Name, X-Focus-Report-Date,
//                                    Idempotency-Key и ответы — как у внешнего приёма (routes/counterpartiesImports.js), плюс обязательный X-OSP-Expected-User.
//                                    202 { jobId, status: 'queued' } + Location; повтор — 200 { jobId, status, repeated: true }; 409 OSP_IDEMPOTENCY_CONFLICT;
//                                    409 OSP_SESSION_MISMATCH; 429 OSP_IMPORT_QUOTA; 503 OSP_COMMIT_UNCERTAIN.
//   GET  /imports/:jobId           — только своё задание, право «изменение»: тот же вид, что у внешнего API; чужое, истёкшее и несуществующее — 404.
//   GET  /imports?idempotencyKey=  — 200 { jobId } или 404: найти принятое задание по ключу повтора (ответ 202 мог потеряться).
// Оба GET доступны и при выключенном приёме файлов (клиент, потерявший ответ, находит своё задание и читает итог).
//
// Регистрируются ВСЕГДА (маршрут попадает в снимок прав tests/osp-api/baseline). Старый портал (нет своей базы или шлюза) и база без схемы этапов 2–3 отвечают
// 503 OSP_FOCUS_UNAVAILABLE (у приёма без схемы — OSP_SCHEMA_MISSING, как у внешнего API), база не ответила — 503 OSP_UNAVAILABLE. Подрядчику — 403 (требование
// к учётке employee в config.access), а не 404: так же, как у остальных внутренних маршрутов сотрудников.
//
// POST /imports: всё, что решается без тела, — ДО его чтения (режим access.user({ preBody: true }): сессия, защита запроса, смена временного пароля, статус
// учётки и требование «сотрудник» идут в onRequest, lib/access.js; остальное — хук admit ниже), от дешёвого к дорогому:
//   1. своя база и очередь (503 OSP_FOCUS_UNAVAILABLE), сессия в cookie (403 OSP_SESSION_REQUIRED: токен Supabase импорт не принимает);
//   2. переключатели OSP_FOCUS_IMPORT и OSP_FOCUS_USER_IMPORT и граница выпуска (app.focusImport.gate) — 503 OSP_IMPORT_DISABLED; барьер записи — 503
//      OSP_READONLY; схема (таблица заданий с владельцем-сотрудником) — 503 OSP_SCHEMA_MISSING. Причина отказа по переключателям клиенту не называется;
//   3. предел загрузок сотрудника в минуту (429), X-OSP-Expected-User = учётка сессии (409 OSP_SESSION_MISMATCH; нет заголовка — 400): запрос из сессии одного
//      сотрудника не ставит задание, выбранное другим, и не занимает ни очередь, ни память;
//   4. право «изменение» — свежим чтением из базы, а не из кэша прав (30 с) (403);
//   5. сессия СУ-10: допуск связи не закрыт (403 OSP_SSO_REAUTH_REQUIRED — войдите заново) и служебный канал проверки допуска настроен (503
//      OSP_SSO_CHECK_UNAVAILABLE): воркер без него не сможет подтвердить допуск;
//   6. тип содержимого, Content-Length, заголовки имени, даты и ключа повтора — 415, 413, 400;
//   7. бюджет принимаемых байтов: общий с внешним API (limiters.counterpartiesImportBudget), доля одного сотрудника (не больше одного предела файла) и
//      одновременная загрузка сотрудника — 429; срок на передачу тела.
// Место (байты, одновременная загрузка) освобождается, когда ответ закрыт И обработчик больше не держит тело (createLease, lib/limits.js) — ровно один раз:
// ответ, ошибка чтения тела и обрыв клиента освобождают одинаково. Клиент мог уйти, пока шли проверки (await): место тогда не занимается вовсе.
// После тела: SHA-256, повторная проверка права и допуска (между началом и концом передачи они могли измениться), постановка (барьер и граница выпуска
// проверяются там же, внутри транзакции). Владелец задания берётся только из серверной сессии: { type: 'user', id, authSource, kcIssuer, kcSubject, accessGrant }.
import crypto from 'node:crypto'
import { z } from 'zod'
import { access } from '../lib/access.js'
import { createCounterpartiesData, isUuid, isVersion } from '../lib/counterpartiesData.js'
import { sendError, RETRY_AFTER_SECONDS } from '../lib/counterpartiesGuard.js'
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT } from '../lib/db.js'
import { moscowToday } from '../lib/apiKeys.js'
import { rightsFromRow } from '../lib/sectionRights.js'
import { readGrantTx } from '../lib/auth/accessGrants.js'
import { createLease } from '../lib/limits.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'
import { FOCUS_PARSE_LIMITS } from '../lib/focus/index.js'
import {
  TEXT as IMPORT_TEXT, BODY_TYPES, BUSY_RETRY_SECONDS, ENQUEUE_DEADLINE_MS, GET_QUERY, IDEMPOTENCY_KEY_PATTERN,
  createSchemaProbe, importFailure, jobView, mediaType, parseUploadHeaders,
} from './counterpartiesImports.js'
import { SCHEMA_MISSING, SCHEMA_MISSING_TEXT, codeOf, schemaMissing, unavailable } from './counterparties.js'

export const FOCUS_BASE = '/api/counterparty-focus'
export const FOCUS_CARDS_URL = `${FOCUS_BASE}/cards`
export const FOCUS_CARD_URL = `${FOCUS_BASE}/cards/:id`
export const FOCUS_IMPORTS_URL = `${FOCUS_BASE}/imports`
export const FOCUS_IMPORT_JOB_URL = `${FOCUS_BASE}/imports/:jobId`
export const EXPECTED_USER_HEADER = 'x-osp-expected-user'
export const FOCUS_UNAVAILABLE = 'OSP_FOCUS_UNAVAILABLE'

export const TEXT = Object.freeze({
  unavailable: 'Отчёты «Контур.Фокус» сейчас недоступны на сервере',
  cardNotFound: 'Контрагент не найден',
  cardId: 'ID контрагента — UUID',
  version: 'Параметры: version — отметка версии из прежнего ответа, texts — только 1',
  noParams: 'Параметры у этого адреса не принимаются',
  idempotencyQuery: 'Укажите idempotencyKey — от 1 до 200 печатных знаков ASCII',
  forbidden: 'Недостаточно прав',
  forbiddenView: 'Недостаточно прав: отчёт «Контур.Фокус» доступен с правом просмотра раздела «Контрагенты»',
  forbiddenEdit: 'Недостаточно прав: загрузка выгрузки «Контур.Фокус» доступна с правом изменения раздела «Контрагенты»',
  sessionRequired: 'Загрузка выгрузки доступна при входе в портал: войдите заново',
  expectedUser: 'Укажите заголовок X-OSP-Expected-User: UUID сотрудника, выбравшего файл',
  mismatch: 'Сессия изменилась: войдите заново и повторите загрузку',
  reauth: 'Доступ к порталу через СУ-10 закрыт или обновился: войдите заново',
  sessionRevoked: 'Сессия завершена — войдите заново',
  ssoCheck: 'Не удалось проверить доступ в СУ-10: повторите позже или обратитесь к администратору портала',
  rate: 'Слишком много загрузок — повторите через минуту',
  ownBudget: 'Вы уже передаёте файл предельного размера: дождитесь окончания передачи и повторите',
  ownBusy: 'Предыдущие загрузки ещё идут: дождитесь их окончания и повторите',
  busy: 'База занята другими операциями — повторите через несколько секунд',
})

// Права «Контрагенты» вошедшего — свежим чтением базы (не из кэша sectionRights, 30 с): отзыв права действует на приём файла сразу. Расчёт —
// тот же rightsFromRow, что у шлюза; запросы — те же, что у sectionRights.js (учебные базы без таблиц прав сюда не относятся: приём есть только
// на новом портале).
const ROW_SQL = 'select r.role, r.counterparty_id, r.is_approved, r.is_blocked from public.user_roles r where r.user_id = $1'
const PERMS_SQL = `select p.section, coalesce(p.can_view, false) as v, coalesce(p.can_edit, false) as e from public.role_permissions p where p.role = $1`
const SUPERADMIN_SQL = 'select exists (select 1 from public.superadmins s where s.user_id = $1) as ok'

const CARD_ID = z.strictObject({ id: z.string().refine(isUuid) })
const CARD_QUERY = z.strictObject({ version: z.string().refine(isVersion).optional(), texts: z.literal('1').optional() })
const NO_QUERY = z.strictObject({})
const JOB_ID = z.strictObject({ jobId: z.string().refine(isUuid) })
const KEY_QUERY = z.strictObject({ idempotencyKey: z.string().regex(IDEMPOTENCY_KEY_PATTERN) })
const EMPLOYEE = { require: 'employee', deny: 'Только сотрудники' }

// db — своя база нового портала (null на старом: маршруты есть, но отвечают 503); sectionRights — кэш прав разделов (lib/sectionRights.js);
// limiters — пределы загрузки сотрудника и общий бюджет (app.js); userImport — OSP_FOCUS_USER_IMPORT; ssoCheckReady — готов ли служебный канал
// СУ-10 для воркера (Admin API и правило организации): bool или функция (в том числе async) — app.js отдаёт результат живой пробы
// (lib/auth/ssoCheckReadiness.js), а не наличие настроек; sessions — модуль сессий (повторная проверка сессии после тела).
// options.schemaCheckMs — { ok, miss } (мс), как у внешнего API (тесты ставят 0); options.enqueueDeadlineMs — общий срок постановки.
export function registerCounterpartyFocus(app, {
  db = null, sectionRights = null, sessions = null, limiters, isReadOnly = () => false, now = Date.now, userImport = false, ssoCheckReady = false, options = {},
}) {
  app.decorateRequest('focusUserUpload', null)
  const data = db ? createCounterpartiesData(db) : null
  const schemaReady = db ? createSchemaProbe(db, { okMs: options.schemaCheckMs?.ok, missMs: options.schemaCheckMs?.miss, userColumns: true }) : null
  const fileLimit = FOCUS_PARSE_LIMITS.fileBytes
  const budget = limiters.counterpartiesImportBudget
  const ownBudget = limiters.focusUserImportBudget
  const ownRate = limiters.focusUserImportRate
  const ownBusy = limiters.focusUserImportBusy
  const bodyTimeout = limiters.counterpartiesImportBodyTimeout
  const enqueueDeadlineMs = options.enqueueDeadlineMs ?? ENQUEUE_DEADLINE_MS
  const ssoReady = async () => (typeof ssoCheckReady === 'function' ? Boolean(await ssoCheckReady()) : Boolean(ssoCheckReady))

  const failWith = (reply, status, code, text, retry = null) => {
    sendError(reply, status, code, text, retry)
    return reply
  }
  const focusUnavailable = (reply) => failWith(reply, 503, FOCUS_UNAVAILABLE, TEXT.unavailable, RETRY_AFTER_SECONDS)

  // Ошибка базы → ответ. schemaCode — код ответа, когда схемы (миграции этапов 2–3) нет. null — не наша ошибка: пусть обработает общий слой (500).
  const dbFailure = (request, reply, err, schemaCode = FOCUS_UNAVAILABLE) => {
    if (err?.name === 'FocusImportError' && err.code === 'schema_missing') {
      request.log.error({ code: 'schema_missing' }, 'counterparty focus: schema')
      return schemaCode === SCHEMA_MISSING
        ? failWith(reply, 503, SCHEMA_MISSING, SCHEMA_MISSING_TEXT, RETRY_AFTER_SECONDS)
        : focusUnavailable(reply)
    }
    if (err?.name === 'FocusImportError' && err.code === 'busy') return failWith(reply, 503, 'OSP_BUSY', TEXT.busy, BUSY_RETRY_SECONDS)
    if (schemaMissing(err)) {
      request.log.error({ code: codeOf(err) || codeOf(err?.cause) }, 'counterparty focus: schema')
      return schemaCode === SCHEMA_MISSING
        ? failWith(reply, 503, SCHEMA_MISSING, SCHEMA_MISSING_TEXT, RETRY_AFTER_SECONDS)
        : focusUnavailable(reply)
    }
    if (unavailable(err)) {
      request.log.error({ code: codeOf(err) || codeOf(err?.cause) || 'CONNECT' }, 'counterparty focus')
      return failWith(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, RETRY_AFTER_SECONDS)
    }
    return null
  }

  // Свежие права вошедшего: rightsFromRow поверх прямых запросов; null — учётки без строки ролей и не суперадминистратора.
  const freshRights = (userId) => db.read(null, async (tx) => {
    const { rows } = await tx.query(ROW_SQL, [userId])
    const row = rows.length === 1 ? { ...rows[0], perms: {} } : null
    if (row) for (const p of (await tx.query(PERMS_SQL, [row.role])).rows) row.perms[p.section] = [p.v === true, p.e === true]
    const superadmin = (await tx.query(SUPERADMIN_SQL, [userId])).rows[0]?.ok === true
    return rightsFromRow(row, superadmin)
  })

  // Право раздела «Контрагенты» (kind: 'view' | 'edit'): кэш прав шлюза (чтение) или свежее чтение (приём файла). true — можно; иначе ответ уже отправлен.
  async function allowed(request, reply, kind, { fresh = false, schemaCode } = {}) {
    let rights
    try {
      rights = fresh ? await freshRights(request.auth.who.userId) : await sectionRights.get(request.auth.who.userId)
    } catch (err) {
      if (dbFailure(request, reply, err, schemaCode)) return false
      throw err
    }
    if (rights?.can('counterparties', kind)) return true
    failWith(reply, 403, 'OSP_FORBIDDEN', kind === 'view' ? TEXT.forbiddenView : TEXT.forbiddenEdit)
    return false
  }

  // Допуск связи СУ-10 сессии: прочитан и не закрыт → { grant }; иначе ответ «войдите заново» уже отправлен (false). Связь чужая — тоже закрыто.
  async function sessionGrant(request, reply) {
    const { session, who } = request.auth
    if (!session.kcIssuer || !session.kcSubject) {
      failWith(reply, 403, 'OSP_SSO_REAUTH_REQUIRED', TEXT.reauth)
      return false
    }
    let link
    try {
      link = await db.read(null, (tx) => readGrantTx(tx, session.kcIssuer, session.kcSubject))
    } catch (err) {
      if (dbFailure(request, reply, err, SCHEMA_MISSING)) return false
      throw err
    }
    if (!link || String(link.userId).toLowerCase() !== String(who.userId).toLowerCase()) {
      failWith(reply, 403, 'OSP_SSO_REAUTH_REQUIRED', TEXT.reauth)
      return false
    }
    // Колонок допуска в базе нет (образ выложен раньше migrate или 20270402 откатили): допуска нет, а принять задание, которое воркер не сможет
    // подтвердить, нельзя — как при отсутствии схемы (после migrate заработает без перезапуска).
    if (link.legacy) {
      request.log.warn({ reason: 'grant_columns_missing' }, 'counterparty focus: приём отклонён — в базе нет колонок допуска СУ-10')
      failWith(reply, 503, SCHEMA_MISSING, SCHEMA_MISSING_TEXT, RETRY_AFTER_SECONDS)
      return false
    }
    if (link.revokedAt !== null) {
      failWith(reply, 403, 'OSP_SSO_REAUTH_REQUIRED', TEXT.reauth)
      return false
    }
    return { grant: link.grant }
  }

  // Сессия запроса ещё действует — свежим чтением базы по idHash: запись из кэша модуля сессий выбрасывается, и lookup идёт в базу. Закрыта (выход,
  // отзыв по группе или организации, статус учётки, истечение) или принадлежит другой учётке → 401 OSP_SESSION_REVOKED (как у обычных маршрутов).
  async function sessionAlive(request, reply) {
    if (!sessions) return true
    const { session, who } = request.auth
    let fresh
    try {
      sessions.forget(session.idHash)
      fresh = await sessions.lookup(session.token)
    } catch (err) {
      if (dbFailure(request, reply, err)) return false
      throw err
    }
    if (!fresh || String(fresh.userId).toLowerCase() !== String(who.userId).toLowerCase()) {
      request.log.warn({ reason: 'session_revoked' }, 'counterparty focus: сессия закрыта за время передачи файла')
      failWith(reply, 401, 'OSP_SESSION_REVOKED', TEXT.sessionRevoked)
      return false
    }
    return true
  }

  // ── Чтение отчёта карточки ──────────────────────────────────────────────────────────────────────────────
  app.route({
    method: 'GET', url: FOCUS_CARD_URL, exposeHeadRoute: false,
    config: { access: access.user(EMPLOYEE) },
    handler: async (request, reply) => {
      if (!data || !sectionRights) return focusUnavailable(reply)
      const params = CARD_ID.safeParse(request.params)
      if (!params.success) return failWith(reply, 400, 'OSP_BAD_REQUEST', TEXT.cardId)
      const query = CARD_QUERY.safeParse(request.query ?? {})
      if (!query.success) return failWith(reply, 400, 'OSP_BAD_REQUEST', TEXT.version)
      if (!(await allowed(request, reply, 'view'))) return reply
      let card
      try {
        card = await data.focusCard(params.data.id.toLowerCase(), { version: query.data.version ?? null, texts: query.data.texts === '1' })
      } catch (err) {
        if (dbFailure(request, reply, err)) return reply
        throw err
      }
      if (!card) return failWith(reply, 404, 'OSP_NOT_FOUND', TEXT.cardNotFound)
      return reply.code(200).header('cache-control', 'no-store').send(card)
    },
  })

  // ── Карточки с отчётом (реестр: число и фильтр) ────────────────────────────────────────────────────────
  app.route({
    method: 'GET', url: FOCUS_CARDS_URL, exposeHeadRoute: false,
    config: { access: access.user(EMPLOYEE) },
    handler: async (request, reply) => {
      if (!data || !sectionRights) return focusUnavailable(reply)
      if (!NO_QUERY.safeParse(request.query ?? {}).success) return failWith(reply, 400, 'OSP_BAD_REQUEST', TEXT.noParams)
      if (!(await allowed(request, reply, 'view'))) return reply
      let ids
      try {
        ids = await data.focusReadyIds()
      } catch (err) {
        if (dbFailure(request, reply, err)) return reply
        throw err
      }
      return reply.code(200).header('cache-control', 'no-store').send({ ids })
    },
  })

  // ── Ход и итог задания сотрудника ──────────────────────────────────────────────────────────────────────
  app.route({
    method: 'GET', url: FOCUS_IMPORT_JOB_URL, exposeHeadRoute: false,
    config: { access: access.user(EMPLOYEE) },
    handler: async (request, reply) => {
      const focus = app.focusImport
      if (!db || !focus || !sectionRights) return focusUnavailable(reply)
      const params = JOB_ID.safeParse(request.params)
      if (!params.success) return failWith(reply, 400, 'OSP_BAD_REQUEST', IMPORT_TEXT.jobId)
      const query = GET_QUERY.safeParse(request.query ?? {})
      if (!query.success) return failWith(reply, 400, 'OSP_BAD_REQUEST', IMPORT_TEXT.query)
      if (!(await allowed(request, reply, 'edit'))) return reply
      let job
      try {
        job = await focus.getJob({
          owner: { type: 'user', id: request.auth.who.userId }, jobId: params.data.jobId.toLowerCase(),
          skipsAfter: query.data.skipsAfter ?? 0, skipsLimit: query.data.skipsLimit ?? 100,
        })
      } catch (err) {
        if (dbFailure(request, reply, err)) return reply
        throw err
      }
      if (!job) return failWith(reply, 404, 'OSP_NOT_FOUND', IMPORT_TEXT.notFound)
      return reply.code(200).header('cache-control', 'no-store').send(jobView(job))
    },
  })

  // Восстановление ID принятого задания по ключу повтора: ответ 202 мог потеряться. Работает и при выключенном приёме.
  app.route({
    method: 'GET', url: FOCUS_IMPORTS_URL, exposeHeadRoute: false,
    config: { access: access.user(EMPLOYEE) },
    handler: async (request, reply) => {
      const focus = app.focusImport
      if (!db || !focus || !sectionRights) return focusUnavailable(reply)
      const query = KEY_QUERY.safeParse(request.query ?? {})
      if (!query.success) return failWith(reply, 400, 'OSP_BAD_REQUEST', TEXT.idempotencyQuery)
      if (!(await allowed(request, reply, 'edit'))) return reply
      // findJobByKey попадает в обёртку app.focusImport вместе с воркером заданий сотрудников; до того — прямой вызов хранилища.
      const find = focus.findJobByKey ?? focus.store.findJobByKey
      let found
      try {
        found = await find({ owner: { type: 'user', id: request.auth.who.userId }, idempotencyKey: query.data.idempotencyKey })
      } catch (err) {
        if (dbFailure(request, reply, err)) return reply
        throw err
      }
      if (!found) return failWith(reply, 404, 'OSP_NOT_FOUND', IMPORT_TEXT.notFound)
      return reply.code(200).header('cache-control', 'no-store').send({ jobId: found.jobId })
    },
  })

  // ── Приём файла ─────────────────────────────────────────────────────────────────────────────────────────
  // До чтения тела (onRequest, после проверок входа access.user({ preBody })). Возвращает reply, если отказ уже отправлен.
  const admit = async (request, reply) => {
    const focus = app.focusImport
    const logRefusal = (reason) => request.log.warn({ reason }, 'counterparty focus: приём отклонён до чтения тела')
    if (!db || !focus) return focusUnavailable(reply)
    const { session, who } = request.auth
    // Токен Supabase (Bearer) сессии не несёт: способ входа задания неизвестен, импорт его не принимает.
    if (session?.authSource !== 'password' && session?.authSource !== 'keycloak') return failWith(reply, 403, 'OSP_SESSION_REQUIRED', TEXT.sessionRequired)
    // Переключатели и граница выпуска: клиенту — общий текст без причины (она описывает устройство выкладки), в журнале службы — отметка.
    if (!userImport || !focus.gate.resolve().ok) {
      logRefusal('import_disabled')
      return failWith(reply, 503, 'OSP_IMPORT_DISABLED', IMPORT_TEXT.disabled, RETRY_AFTER_SECONDS)
    }
    if (isReadOnly({ fresh: true })) {
      logRefusal('read_only')
      return failWith(reply, 503, READONLY_CODE, READONLY_TEXT, RETRY_AFTER_SECONDS)
    }
    try {
      if (!(await schemaReady())) {
        logRefusal('schema_missing')
        return failWith(reply, 503, SCHEMA_MISSING, SCHEMA_MISSING_TEXT, RETRY_AFTER_SECONDS)
      }
    } catch (err) {
      if (dbFailure(request, reply, err, SCHEMA_MISSING)) return reply
      throw err
    }
    if (!ownRate.take(who.userId)) return failWith(reply, 429, 'OSP_RATE_LIMIT', TEXT.rate, RETRY_AFTER_SECONDS)
    // Ожидаемая учётка — учётка, которой выбран файл: сессия могла смениться в соседнем окне, пока файл готовился.
    const expected = request.headers[EXPECTED_USER_HEADER]
    if (typeof expected !== 'string' || !isUuid(expected)) return failWith(reply, 400, 'OSP_BAD_REQUEST', TEXT.expectedUser)
    if (expected.toLowerCase() !== String(who.userId).toLowerCase()) return failWith(reply, 409, 'OSP_SESSION_MISMATCH', TEXT.mismatch)
    if (!(await allowed(request, reply, 'edit', { fresh: true, schemaCode: SCHEMA_MISSING }))) return reply
    if (session.authSource === 'keycloak') {
      // Воркер подтверждает допуск живым вопросом к СУ-10: без служебного канала задание не принять (его не к чему применить).
      if (!(await ssoReady())) {
        logRefusal('sso_check_unavailable')
        return failWith(reply, 503, 'OSP_SSO_CHECK_UNAVAILABLE', TEXT.ssoCheck, RETRY_AFTER_SECONDS)
      }
      if (!(await sessionGrant(request, reply))) return reply
    }
    if (!BODY_TYPES.has(mediaType(request.headers['content-type']))) return failWith(reply, 415, 'OSP_UNSUPPORTED_MEDIA_TYPE', IMPORT_TEXT.badType)
    const declared = request.headers['content-length']
    const chunked = request.headers['transfer-encoding'] !== undefined
    const size = declared !== undefined ? Number(declared) : null
    if (size !== null && !(size >= 0)) return failWith(reply, 400, 'OSP_BAD_REQUEST', IMPORT_TEXT.empty)
    if (size !== null && size > fileLimit) return failWith(reply, 413, 'OSP_PAYLOAD_TOO_LARGE', IMPORT_TEXT.tooLarge(fileLimit))
    if (!chunked && !size) return failWith(reply, 400, 'OSP_BAD_REQUEST', IMPORT_TEXT.empty)
    const headers = parseUploadHeaders(request, moscowToday(now()))
    if (!headers.ok) return failWith(reply, 400, 'OSP_BAD_REQUEST', headers.text)
    request.focusUserUpload = { fileName: headers.fileName, reportDate: headers.reportDate, idempotencyKey: headers.idempotencyKey }
    // Бюджет памяти — последней проверкой, синхронно с занятием места: клиент мог уйти, пока шли проверки выше (await) — «close» тогда уже был,
    // и место осталось бы занятым навсегда.
    if (reply.raw.destroyed) return reply
    const reserve = size ?? fileLimit
    const ownRelease = ownBudget.acquire(who.userId, reserve)
    if (!ownRelease) return failWith(reply, 429, 'OSP_RATE_LIMIT', TEXT.ownBudget, BUSY_RETRY_SECONDS)
    const totalRelease = budget.acquire(reserve)
    if (!totalRelease) {
      ownRelease()
      return failWith(reply, 429, 'OSP_RATE_LIMIT', IMPORT_TEXT.budget, BUSY_RETRY_SECONDS)
    }
    const busyRelease = ownBusy.acquire(who.userId)
    if (!busyRelease) {
      totalRelease()
      ownRelease()
      return failWith(reply, 429, 'OSP_RATE_LIMIT', TEXT.ownBusy, BUSY_RETRY_SECONDS)
    }
    const lease = createLease(() => { busyRelease(); totalRelease(); ownRelease() })
    request.focusUserUpload.lease = lease
    reply.raw.once('close', lease.close)
    // Срок на передачу тела: с этой минуты и до конца тела. Истёк — соединение закрывается («close» освободит место).
    const deadline = bodyTimeout.baseMs + Math.ceil(reserve / bodyTimeout.bytesPerSec) * 1000
    const timer = setTimeout(() => {
      request.log.warn({ reason: 'body_timeout' }, 'counterparty focus: тело не передано в срок')
      request.raw.destroy()
    }, deadline)
    timer.unref?.()
    request.raw.once('end', () => clearTimeout(timer))
    reply.raw.once('close', () => clearTimeout(timer))
  }

  // Тело принято целиком: хеш, повторная проверка права и допуска, постановка, ответ. signal — обрыв клиента или срок постановки.
  const accept = async (request, reply, signal) => {
    const focus = app.focusImport
    const { fileName, reportDate, idempotencyKey } = request.focusUserUpload
    const { session, who } = request.auth
    const bytes = request.body
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) return failWith(reply, 400, 'OSP_BAD_REQUEST', IMPORT_TEXT.empty)
    // Клиент ушёл, пока читалось тело: задание никому не нужно (повтор с тем же ключом создаст его).
    if (reply.raw.destroyed) return reply
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
    // Право и допуск за время передачи файла могли измениться: решает состояние на момент постановки.
    if (!(await allowed(request, reply, 'edit', { fresh: true, schemaCode: SCHEMA_MISSING }))) return reply
    // Сессию могли закрыть за время передачи файла (выход, отзыв, истечение): читается из базы, а не из кэша службы (его срок — секунды).
    if (!(await sessionAlive(request, reply))) return reply
    const owner = { type: 'user', id: who.userId, authSource: session.authSource }
    if (session.authSource === 'keycloak') {
      const granted = await sessionGrant(request, reply)
      if (!granted) return reply
      Object.assign(owner, { kcIssuer: session.kcIssuer, kcSubject: session.kcSubject, accessGrant: granted.grant })
    }
    let result
    try {
      result = await focus.enqueue({ owner, idempotencyKey, fileName, reportDate, bytes, sha256 }, { signal })
    } catch (err) {
      const failure = importFailure(err, focus.store)
      if (failure) return failWith(reply, failure.status, failure.code, failure.text, failure.retry ?? null)
      if (dbFailure(request, reply, err, SCHEMA_MISSING)) return reply
      throw err
    }
    const location = `${FOCUS_IMPORTS_URL}/${result.jobId}`
    if (result.status === 'created') return reply.code(202).header('cache-control', 'no-store').header('location', location).send({ jobId: result.jobId, status: 'queued' })
    // Повтор: задание уже есть — отдаём его текущий статус (оно могло уже завершиться).
    let current
    try {
      current = await focus.getJob({ owner: { type: 'user', id: who.userId }, jobId: result.jobId, skipsLimit: 1 })
    } catch (err) {
      if (dbFailure(request, reply, err)) return reply
      throw err
    }
    // Задание убрали по сроку хранения между двумя запросами: пусть клиент повторит запрос — ключ повтора уже свободен.
    if (!current) return failWith(reply, 503, DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT, BUSY_RETRY_SECONDS)
    return reply.code(200).header('cache-control', 'no-store').header('location', location).send({ jobId: result.jobId, status: current.status, repeated: true })
  }

  // Ошибки разбора тела и прочие, что не поймал сам обработчик: те же { error, code } и no-store, что у остальных ответов.
  const onError = (err, request, reply) => {
    if (err?.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || err?.statusCode === 413) return failWith(reply, 413, 'OSP_PAYLOAD_TOO_LARGE', IMPORT_TEXT.tooLarge(fileLimit))
    if (err?.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') return failWith(reply, 415, 'OSP_UNSUPPORTED_MEDIA_TYPE', IMPORT_TEXT.badType)
    if (err?.statusCode && err.statusCode < 500) return failWith(reply, err.statusCode, 'OSP_BAD_REQUEST', 'Запрос не принят: тело не совпало с заголовками')
    request.log.error({ route: request.routeOptions?.url, code: codeOf(err) || err?.name || 'error' }, 'counterparty focus: unhandled')
    return failWith(reply, 500, 'OSP_INTERNAL', IMPORT_TEXT.internal)
  }

  app.register(async (scope) => {
    // Тело — сырые байты: JSON и текст здесь не принимаются. Подходящий тип проверен выше (admit), разбор — любой тип, чтобы выбор решал один код.
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: fileLimit }, (req, body, done) => done(null, body))
    scope.setErrorHandler(onError)

    scope.route({
      method: 'POST', url: FOCUS_IMPORTS_URL, exposeHeadRoute: false, bodyLimit: fileLimit,
      config: { access: access.user({ ...EMPLOYEE, preBody: true }) },
      onRequest: admit,
      handler: async (request, reply) => {
        // Клиент ушёл, пока шла проверка до тела (admit вернулся, не заполнив данные загрузки): отвечать некому.
        if (!request.focusUserUpload?.lease) return reply
        // С этой минуты тело файла держит обработчик: байты и места освободятся, когда ответ закрыт И обработчик закончил (finally ниже).
        const { lease } = request.focusUserUpload
        lease.hold()
        // Обрыв клиента и общий срок постановки отменяют запись, пока она не началась (или откатывают её).
        const abort = new AbortController()
        const onClose = () => { if (!reply.raw.writableEnded) abort.abort() }
        reply.raw.once('close', onClose)
        const deadline = setTimeout(() => abort.abort(), enqueueDeadlineMs)
        try {
          return await accept(request, reply, abort.signal)
        } finally {
          clearTimeout(deadline)
          reply.raw.off('close', onClose)
          lease.done()
        }
      },
    })
  })

  return { data }
}
