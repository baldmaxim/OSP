// POST /api/counterparties/v1/imports и GET /api/counterparties/v1/imports/:jobId — приём выгрузки «Мои контрагенты» (XLSX) от смежной системы
// и ход её обработки (этап 2 «Контур.Фокус», план ред. 4, §4 п. 1 и 6, §5). Очередь, воркер и весь SQL заданий — в src/lib/focusImport*.js
// (app.focusImport.enqueue и .getJob); здесь только HTTP: ключ, предел памяти, заголовки, тело и ответы. Описание для потребителя —
// docs/COUNTERPARTIES_API.md, раздел «Загрузка выгрузки».
//
//   POST /imports        — counterparties_focus_import: тело — бинарный XLSX (Content-Type application/vnd.openxmlformats-officedocument.spreadsheetml.sheet
//                          или application/octet-stream), не больше предела файла разбора (25 МиБ); заголовки: X-Focus-File-Name (имя, UTF-8 в
//                          percent-кодировке — декодируется один раз), X-Focus-Report-Date (ГГГГ-ММ-ДД) и/или дата в имени «Мои_контрагенты-ГГГГ-ММ-ДД.xlsx»,
//                          Idempotency-Key (необязательный, 1–200 знаков). Новое задание — 202 { jobId, status: 'queued' } и Location; повтор с тем же
//                          ключом и теми же данными — 200 { jobId, status: <текущий>, repeated: true }; тот же ключ с другими данными — 409.
//   GET /imports/:jobId  — то же право: статус, даты, счётчики и постраничный список пропусков { row, code, field }; только задание этого ключа,
//                          чужое и несуществующее — одинаковый 404; ни байтов файла, ни содержимого ячеек.
//
// Всё, что можно решить БЕЗ тела, решается до его чтения (хук onRequest маршрута; config.access принимает уже проведённую проверку,
// lib/counterpartiesGuard.js), порядок — от дешёвого к дорогому:
//   1. ключ и право (401, 403, 429; пределы загрузки — свои: counterpartiesImportRate и counterpartiesImportBusy);
//   2. флаг приёма и граница выпуска (app.focusImport.gate) — 503 OSP_IMPORT_DISABLED; барьер записи (свежее чтение файла) — 503 OSP_READONLY;
//      схема базы (таблица заданий) — 503 OSP_SCHEMA_MISSING; база недоступна — 503 OSP_UNAVAILABLE. Причина отказа по флагу и границе в ответ
//      не попадает (это устройство выкладки): в журнале вызовов — import_disabled;
//   3. тип содержимого, Content-Length, заголовки имени, даты и ключа повтора — 400, 413, 415;
//   4. бюджет принимаемых байтов: общий (limiters.counterpartiesImportBudget) и доля одного ключа (counterpartiesImportKeyBudget — не больше одного
//      предела файла, чтобы один ключ не выбрал весь общий бюджет): по Content-Length, без него (chunked) — весь предел файла; 429 при нехватке;
//   5. срок на передачу тела (limiters.counterpartiesImportBodyTimeout): базовый + размер при минимальной скорости; истёк — соединение закрывается.
// Место (байты, одновременная загрузка ключа) освобождается, когда ответ закрыт И обработчик больше не держит тело (createLease, lib/limits.js):
// ответ, ошибка чтения тела и обрыв клиента освобождают одинаково, но клиент, оборвавший запрос во время постановки, не освобождает память раньше,
// чем её покинет тело файла (иначе при бюджете 30 МиБ в памяти оказалось бы 40).
// После тела: SHA-256 и enqueue. Квоты активных заданий (ключ — 3 задания и 60 МиБ, очередь — 10 и 150 МиБ) проверяет постановка внутри транзакции
// (после тела: состояние очереди меняется параллельными постановками, и заранее его не узнать без той же транзакции).
// Ошибки — { error, code }, Cache-Control: no-store; Retry-After — у 429 и 503. Журнал вызовов — ресурс counterparties_focus_import.
import crypto from 'node:crypto'
import { z } from 'zod'
import { access } from '../lib/access.js'
import { createCounterpartiesGuard, sendError, RETRY_AFTER_SECONDS } from '../lib/counterpartiesGuard.js'
import { DB_UNAVAILABLE, DB_UNAVAILABLE_TEXT } from '../lib/db.js'
import { CP_FOCUS_IMPORT, moscowToday } from '../lib/apiKeys.js'
import { MIN_REPORT_DATE } from '../lib/focusImportStore.js'
import { createLease } from '../lib/limits.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'
import { FOCUS_PARSE_LIMITS, MAX_FILE_NAME_CHARS } from '../lib/focus/index.js'
import { isUuid } from '../lib/counterpartiesData.js'
import { COUNTERPARTIES_BASE, SCHEMA_MISSING, SCHEMA_MISSING_TEXT, codeOf, schemaMissing, unavailable } from './counterparties.js'

export const COUNTERPARTIES_IMPORTS_URL = `${COUNTERPARTIES_BASE}/imports`
export const COUNTERPARTIES_IMPORT_JOB_URL = `${COUNTERPARTIES_BASE}/imports/:jobId`

const reasonOf = (what) => `Внешний API «Контрагенты» для смежных систем: ${what}; межсистемный ключ API портала семейства counterparties в заголовке X-API-Key с правом ${CP_FOCUS_IMPORT}`
export const COUNTERPARTIES_IMPORTS_REASON = reasonOf('приём одной выгрузки XLSX «Мои контрагенты» в очередь обработки (тело — файл, ответ 202 с ID задания)')
export const COUNTERPARTIES_IMPORT_JOB_REASON = reasonOf('статус и итог задания загрузки (счётчики, причины пропусков по строкам), только задание этого ключа; только чтение')

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
export const BODY_TYPES = new Set([XLSX_TYPE, 'application/octet-stream'])
export const FILE_NAME_HEADER = 'x-focus-file-name'
export const REPORT_DATE_HEADER = 'x-focus-report-date'
export const IDEMPOTENCY_HEADER = 'idempotency-key'
// Имя файла: предел хранилища (focusData.js) — длиннее оно резалось бы вместе с расширением; в percent-кодировке знак занимает до 12 знаков (UTF-8, 4 байта).
const FILE_NAME_CHARS_MAX = MAX_FILE_NAME_CHARS
const FILE_NAME_RAW_MAX = FILE_NAME_CHARS_MAX * 12
export const IDEMPOTENCY_KEY_PATTERN = /^[\x20-\x7e]{1,200}$/
const NAME_DATE = /^Мои_контрагенты-(\d{4})-(\d{2})-(\d{2})\.xlsx$/
// Детальная выгрузка одной компании: «<название>-<ОГРН 13 или ОГРНИП 15 цифр>-ГГГГ-ММ-ДД.xlsx». Тот же шаблон — на клиенте (focusImportModel.js).
const NAME_DATE_COMPANY = /^.+-(?:\d{13}|\d{15})-(\d{4})-(\d{2})-(\d{2})\.xlsx$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
export const BUSY_RETRY_SECONDS = 5
// Общий срок постановки (ожидание общего замка очереди и запись): меньше proxy_read_timeout (60 с у контейнера сайта, 65 с у общего nginx).
export const ENQUEUE_DEADLINE_MS = 45_000

export const TEXT = Object.freeze({
  disabled: 'Приём выгрузок сейчас выключен на сервере. Повторите позже или обратитесь к администратору портала',
  badType: `Тело запроса — файл XLSX: Content-Type ${XLSX_TYPE} или application/octet-stream`,
  empty: 'Тело запроса пусто: передайте файл XLSX в теле запроса',
  tooLarge: (limit) => `Файл больше предела ${Math.floor(limit / 1024 / 1024)} МиБ`,
  budget: 'Сервер сейчас принимает другие файлы — повторите через несколько секунд',
  keyBudget: 'Этот ключ уже передаёт файл предельного размера: дождитесь окончания передачи и повторите',
  fileName: `Укажите имя файла в заголовке X-Focus-File-Name: UTF-8 в percent-кодировке, без пути и управляющих знаков, не длиннее ${FILE_NAME_CHARS_MAX} знаков`,
  duplicateHeader: (name) => `Заголовок ${name} передан несколько раз`,
  dateFormat: 'Дата отчёта — календарный день ГГГГ-ММ-ДД (заголовок X-Focus-Report-Date или имя «Мои_контрагенты-ГГГГ-ММ-ДД.xlsx» / «Название-ОГРН-ГГГГ-ММ-ДД.xlsx»)',
  dateMissing: 'Не указана дата отчёта: передайте её в заголовке X-Focus-Report-Date (ГГГГ-ММ-ДД) или назовите файл «Мои_контрагенты-ГГГГ-ММ-ДД.xlsx» (карточка компании — «Название-ОГРН-ГГГГ-ММ-ДД.xlsx»)',
  dateMismatch: 'Дата в заголовке X-Focus-Report-Date не совпадает с датой в имени файла',
  dateFuture: 'Дата отчёта не может быть в будущем (по московскому дню)',
  dateOld: `Дата отчёта не может быть раньше ${MIN_REPORT_DATE}`,
  idempotency: 'Idempotency-Key — от 1 до 200 печатных знаков ASCII',
  conflict: 'Этот Idempotency-Key уже использован с другим файлом, датой отчёта или именем: для новой выгрузки возьмите новый ключ',
  keyChanged: 'Ключ больше не действует (отозван, удалён, истёк срок) или у него нет права на загрузку',
  commitUncertain: 'Не удалось подтвердить, принято ли задание. Повторите запрос с тем же Idempotency-Key: без него повтор может создать второе задание',
  busy: 'База занята другими операциями — повторите через несколько секунд',
  jobId: 'ID задания — UUID',
  notFound: 'Задание не найдено',
  query: 'Неверные параметры: skipsAfter — целое от 0, skipsLimit — от 1 до 1000',
  internal: 'Внутренняя ошибка службы. Повторите запрос позже',
  aborted: 'Клиент закрыл соединение до ответа',
})

// Календарная дата «ГГГГ-ММ-ДД» без сдвигов: 2026-02-30 — не дата.
export function validDate(text) {
  if (typeof text !== 'string' || !DATE.test(text)) return false
  const d = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text
}

// Сколько раз заголовок передан: Node склеивает повторы одного заголовка через запятую, и значение с запятой отличить от повтора нельзя.
function headerCount(request, name) {
  const raw = request.raw.rawHeaders
  let n = 0
  for (let i = 0; i < raw.length; i += 2) if (raw[i].toLowerCase() === name) n += 1
  return n
}

// Имя файла из X-Focus-File-Name: значение — только печатные ASCII (percent-кодировка), декодируется ОДИН раз как UTF-8. Неверная кодировка,
// пустое имя, путь, управляющие и невидимые знаки, слишком длинное — null. Результат — в NFC (macOS отдаёт имена в NFD, а «й» там — две буквы).
export function decodeFileName(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > FILE_NAME_RAW_MAX || !/^[\x20-\x7e]+$/.test(raw)) return null
  let decoded
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  const name = decoded.normalize('NFC').trim()
  if (!name || [...name].length > FILE_NAME_CHARS_MAX) return null
  if (INVISIBLE.test(name) || name.includes('/') || name.includes('\\') || /^\.+$/.test(name)) return null
  return name
}

// Дата из имени утверждённого формата (реестр «Мои_контрагенты-ГГГГ-ММ-ДД.xlsx» или детальная выгрузка «Название-ОГРН-ГГГГ-ММ-ДД.xlsx»):
// undefined — имя другого вида (даты в нём нет), null — формат тот, но даты такой нет, иначе «ГГГГ-ММ-ДД».
export function dateFromFileName(name) {
  const m = NAME_DATE.exec(name) ?? NAME_DATE_COMPANY.exec(name)
  if (!m) return undefined
  const date = `${m[1]}-${m[2]}-${m[3]}`
  return validDate(date) ? date : null
}

// Заголовки загрузки → { ok: true, fileName, reportDate, idempotencyKey } | { ok: false, text }. today — «ГГГГ-ММ-ДД» по Москве.
export function parseUploadHeaders(request, today) {
  for (const name of [FILE_NAME_HEADER, REPORT_DATE_HEADER, IDEMPOTENCY_HEADER]) {
    if (headerCount(request, name) > 1) return { ok: false, text: TEXT.duplicateHeader(name) }
  }
  const fileName = decodeFileName(request.headers[FILE_NAME_HEADER])
  if (!fileName) return { ok: false, text: TEXT.fileName }
  let reportDate = null
  const header = request.headers[REPORT_DATE_HEADER]
  if (header !== undefined) {
    if (!validDate(header)) return { ok: false, text: TEXT.dateFormat }
    reportDate = header
  }
  const fromName = dateFromFileName(fileName)
  if (fromName === null) return { ok: false, text: TEXT.dateFormat }
  if (fromName !== undefined) {
    if (reportDate !== null && reportDate !== fromName) return { ok: false, text: TEXT.dateMismatch }
    reportDate = fromName
  }
  if (reportDate === null) return { ok: false, text: TEXT.dateMissing }
  if (reportDate < MIN_REPORT_DATE) return { ok: false, text: TEXT.dateOld }
  if (reportDate > today) return { ok: false, text: TEXT.dateFuture }
  let idempotencyKey = null
  const key = request.headers[IDEMPOTENCY_HEADER]
  if (key !== undefined) {
    if (!IDEMPOTENCY_KEY_PATTERN.test(key)) return { ok: false, text: TEXT.idempotency }
    idempotencyKey = key
  }
  return { ok: true, fileName, reportDate, idempotencyKey }
}

export const mediaType = (header) => String(header || '').split(';', 1)[0].trim().toLowerCase()

// Есть ли таблица заданий: запрос к базе не чаще раза в несколько секунд (ответ «есть» держится дольше), одновременные вызовы делят один запрос.
// Нужна до чтения тела: образ выложен до migrate — принимать файл, который некуда записать, незачем.
// userColumns: true — приём от сотрудников портала (routes/counterpartyFocus.js): мало таблицы заданий этапа 2, нужны ещё столбцы владельца-сотрудника
// из миграции 20270401 (user_id, owner_access_grant); образ, выложенный до неё, получил бы ошибку базы уже после чтения всего файла.
const JOBS_TABLE_SQL = "select to_regclass('osp_private.counterparty_focus_import_jobs') is not null as ok"
const JOBS_USER_COLUMNS_SQL = `select (select count(*) from pg_catalog.pg_attribute
    where attrelid = to_regclass('osp_private.counterparty_focus_import_jobs') and attname in ('user_id', 'owner_access_grant') and not attisdropped) = 2 as ok`
export function createSchemaProbe(db, { okMs = 30_000, missMs = 3_000, now = Date.now, userColumns = false } = {}) {
  const sql = userColumns ? JOBS_USER_COLUMNS_SQL : JOBS_TABLE_SQL
  // undefined (не задано) → значения по умолчанию; 0 — не помнить вовсе.
  let state = { at: -Infinity, ok: false }
  let flight = null
  return async function schemaReady() {
    if (now() - state.at < (state.ok ? okMs : missMs)) return state.ok
    flight ||= db.read(null, async (tx) => (await tx.query(sql)).rows[0].ok)
      .then((ok) => { state = { at: now(), ok: ok === true }; return state.ok })
      .finally(() => { flight = null })
    return flight
  }
}

// Ошибка постановки (FocusImportError) → ответ. null — не наша ошибка: пусть обработает общий слой.
export function importFailure(err, store) {
  if (err?.name !== 'FocusImportError') return null
  const o = store.options
  switch (err.code) {
    case 'disabled': return { status: 503, code: 'OSP_IMPORT_DISABLED', text: TEXT.disabled, retry: RETRY_AFTER_SECONDS, reason: 'import_disabled' }
    case 'barrier': return { status: 503, code: READONLY_CODE, text: READONLY_TEXT, retry: RETRY_AFTER_SECONDS, reason: 'read_only' }
    case 'schema_missing': return { status: 503, code: SCHEMA_MISSING, text: SCHEMA_MISSING_TEXT, retry: RETRY_AFTER_SECONDS, reason: 'schema_missing' }
    case 'conflict': return { status: 409, code: 'OSP_IDEMPOTENCY_CONFLICT', text: TEXT.conflict, reason: 'conflict' }
    case 'quota': {
      const mib = (n) => Math.floor(n / 1024 / 1024)
      const text = err.scope === 'queue'
        ? 'Очередь обработки сейчас заполнена: повторите позже'
        : err.scope === 'user'
          ? `У вас уже есть незавершённые загрузки (не больше ${o.keyActiveJobs} и ${mib(o.keyActiveBytes)} МиБ): дождитесь их окончания и повторите`
          : `У ключа уже есть незавершённые задания (не больше ${o.keyActiveJobs} заданий и ${mib(o.keyActiveBytes)} МиБ): дождитесь их завершения (GET /imports/{jobId}) и повторите`
      return { status: 429, code: 'OSP_IMPORT_QUOTA', text, retry: RETRY_AFTER_SECONDS, reason: 'quota' }
    }
    case 'busy': return { status: 503, code: 'OSP_BUSY', text: TEXT.busy, retry: BUSY_RETRY_SECONDS, reason: 'db_busy' }
    case 'api_key_invalid': return { status: 401, code: 'OSP_API_KEY_INVALID', text: TEXT.keyChanged, reason: 'key_changed' }
    // Задание сотрудника портала (routes/counterpartyFocus.js): учётку удалили, пока шла передача файла.
    case 'user_invalid': return { status: 403, code: 'OSP_ACCOUNT_DISABLED', text: 'Учётная запись не найдена или отключена', reason: 'user_invalid' }
    case 'commit_uncertain': return { status: 503, code: 'OSP_COMMIT_UNCERTAIN', text: TEXT.commitUncertain, retry: BUSY_RETRY_SECONDS, reason: 'commit_uncertain' }
    case 'invalid_request': {
      const bad = (text, status = 400) => ({ status, code: status === 413 ? 'OSP_PAYLOAD_TOO_LARGE' : 'OSP_BAD_REQUEST', text, reason: 'bad_param' })
      if (err.why === 'file_name') return bad(TEXT.fileName)
      if (err.why === 'report_date') return bad(TEXT.dateFormat)
      if (err.why === 'report_date_future') return bad(TEXT.dateFuture)
      if (err.why === 'idempotency_key') return bad(TEXT.idempotency)
      if (err.why === 'bytes') return bad(TEXT.tooLarge(o.maxFileBytes), 413)
      return null // owner (api_key_id, user_id, owner_*), sha256 — ошибка кода, не клиента
    }
    default: return null
  }
}

export const GET_QUERY = z.strictObject({
  skipsAfter: z.string().regex(/^\d{1,9}$/).transform(Number).optional(),
  skipsLimit: z.string().regex(/^\d{1,4}$/).transform(Number).pipe(z.number().int().min(1).max(1000)).optional(),
})

// Явный перечень полей ответа: байтов файла и чужих данных в нём быть не может, что бы ни вернуло хранилище.
export const jobView = (job) => ({
  jobId: job.id, status: job.status, reportDate: job.reportDate, fileName: job.fileName, fileSize: job.fileSize,
  attempts: job.attempts, maxAttempts: job.maxAttempts, createdAt: job.createdAt, startedAt: job.startedAt, finishedAt: job.finishedAt,
  errorCode: job.errorCode ?? null, result: job.result ?? null,
  skips: { total: job.skips.total, items: job.skips.items.map((s) => ({ row: s.row, code: s.code, field: s.field ?? null })), nextAfter: job.skips.nextAfter },
})

// options.schemaCheckMs — { ok, miss } (мс): как долго помнить результат проверки таблицы заданий (тесты ставят 0);
// options.enqueueDeadlineMs — общий срок постановки (по умолчанию 45 с — меньше proxy_read_timeout 60 с у обоих nginx: клиент получает ответ службы, а не 504 прокси).
export function registerCounterpartiesImports(app, { db, apiKeys, limiters, isReadOnly = () => false, now = Date.now, options = {} }) {
  if (!app.hasRequestDecorator('counterparties')) app.decorateRequest('counterparties', null)
  app.decorateRequest('focusUpload', null)
  const readGuard = createCounterpartiesGuard({ apiKeys, limiters })
  const uploadGuard = createCounterpartiesGuard({ apiKeys, limiters, rate: 'counterpartiesImportRate', busy: 'counterpartiesImportBusy' })
  const schemaReady = createSchemaProbe(db, { okMs: options.schemaCheckMs?.ok, missMs: options.schemaCheckMs?.miss })
  const fileLimit = FOCUS_PARSE_LIMITS.fileBytes
  const budget = limiters.counterpartiesImportBudget
  const keyBudget = limiters.counterpartiesImportKeyBudget
  const bodyTimeout = limiters.counterpartiesImportBodyTimeout
  const enqueueDeadlineMs = options.enqueueDeadlineMs ?? ENQUEUE_DEADLINE_MS

  const refuse = (guard, request, reply, { status, code, text, retry = null, reason = null }) => {
    if (reason) guard.note(request, { reason })
    return sendError(reply, status, code, text, retry)
  }
  const dbDown = (request, reply, err, guard) => {
    if (schemaMissing(err)) {
      request.log.error({ code: codeOf(err) || codeOf(err?.cause) }, 'counterparties imports: schema')
      return refuse(guard, request, reply, { status: 503, code: SCHEMA_MISSING, text: SCHEMA_MISSING_TEXT, retry: RETRY_AFTER_SECONDS, reason: 'schema_missing' })
    }
    if (unavailable(err)) {
      request.log.error({ code: codeOf(err) || codeOf(err?.cause) || 'CONNECT' }, 'counterparties imports')
      return refuse(guard, request, reply, { status: 503, code: DB_UNAVAILABLE, text: DB_UNAVAILABLE_TEXT, retry: RETRY_AFTER_SECONDS })
    }
    return null
  }

  // До чтения тела (onRequest). Возвращает reply, если отказ уже отправлен.
  const admit = async (request, reply) => {
    if (!(await uploadGuard.check(CP_FOCUS_IMPORT)(request, reply))) return reply
    const focus = app.focusImport
    const fail = (failure) => {
      refuse(uploadGuard, request, reply, failure)
      return reply
    }
    // Приём выключен: флаг и граница выпуска. Клиенту — общий текст без причины (она описывает устройство выкладки), в журнале вызовов — import_disabled.
    if (!focus || !focus.gate.resolve().ok) return fail({ status: 503, code: 'OSP_IMPORT_DISABLED', text: TEXT.disabled, retry: RETRY_AFTER_SECONDS, reason: 'import_disabled' })
    if (isReadOnly({ fresh: true })) return fail({ status: 503, code: READONLY_CODE, text: READONLY_TEXT, retry: RETRY_AFTER_SECONDS, reason: 'read_only' })
    try {
      if (!(await schemaReady())) return fail({ status: 503, code: SCHEMA_MISSING, text: SCHEMA_MISSING_TEXT, retry: RETRY_AFTER_SECONDS, reason: 'schema_missing' })
    } catch (err) {
      if (dbDown(request, reply, err, uploadGuard)) return reply
      throw err
    }
    if (!BODY_TYPES.has(mediaType(request.headers['content-type']))) return fail({ status: 415, code: 'OSP_UNSUPPORTED_MEDIA_TYPE', text: TEXT.badType, reason: 'bad_param' })
    const declared = request.headers['content-length']
    const chunked = request.headers['transfer-encoding'] !== undefined
    const size = declared !== undefined ? Number(declared) : null
    if (size !== null && !(size >= 0)) return fail({ status: 400, code: 'OSP_BAD_REQUEST', text: TEXT.empty, reason: 'bad_param' })
    if (size !== null && size > fileLimit) return fail({ status: 413, code: 'OSP_PAYLOAD_TOO_LARGE', text: TEXT.tooLarge(fileLimit), reason: 'too_large' })
    if (!chunked && !size) return fail({ status: 400, code: 'OSP_BAD_REQUEST', text: TEXT.empty, reason: 'bad_param' })
    const headers = parseUploadHeaders(request, moscowToday(now()))
    if (!headers.ok) return fail({ status: 400, code: 'OSP_BAD_REQUEST', text: headers.text, reason: 'bad_param' })
    request.focusUpload = { fileName: headers.fileName, reportDate: headers.reportDate, idempotencyKey: headers.idempotencyKey }
    // Бюджет памяти — последней проверкой: отказу выше место занимать незачем. Клиент мог уйти, пока шли проверки выше (await): тогда «close»
    // уже был, и место осталось бы занятым навсегда — проверка и занятие места идут синхронно, без await между ними.
    if (reply.raw.destroyed) return reply
    const reserve = size ?? fileLimit
    const ownRelease = keyBudget.acquire(request.counterparties.key.id, reserve)
    if (!ownRelease) return fail({ status: 429, code: 'OSP_RATE_LIMIT', text: TEXT.keyBudget, retry: BUSY_RETRY_SECONDS, reason: 'busy' })
    const totalRelease = budget.acquire(reserve)
    if (!totalRelease) {
      ownRelease()
      return fail({ status: 429, code: 'OSP_RATE_LIMIT', text: TEXT.budget, retry: BUSY_RETRY_SECONDS, reason: 'body_budget' })
    }
    const lease = createLease(() => { totalRelease(); ownRelease() })
    request.focusUpload.lease = lease
    reply.raw.once('close', lease.close)
    // Срок на передачу тела: с этой минуты и до конца тела. Истёк — соединение закрывается (ответ не нужен: клиент уже не укладывается), «close»
    // освободит место; строка в журнал вызовов пишется сразу — при закрытом сокете onResponse не вызывается.
    const deadline = bodyTimeout.baseMs + Math.ceil(reserve / bodyTimeout.bytesPerSec) * 1000
    const timer = setTimeout(() => {
      uploadGuard.note(request, { reason: 'body_timeout' })
      uploadGuard.logNow(request, 408)
      request.raw.destroy()
    }, deadline)
    timer.unref?.()
    request.raw.once('end', () => clearTimeout(timer))
    reply.raw.once('close', () => clearTimeout(timer))
  }

  // Тело принято целиком: хеш, постановка, ответ. signal — обрыв клиента или срок постановки.
  const accept = async (request, reply, signal) => {
    const { fileName, reportDate, idempotencyKey } = request.focusUpload
    const focus = app.focusImport
    const bytes = request.body
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) return refuse(uploadGuard, request, reply, { status: 400, code: 'OSP_BAD_REQUEST', text: TEXT.empty, reason: 'bad_param' })
    // Клиент ушёл, пока читалось тело: задание никому не нужно (повтор с тем же ключом создаст его).
    if (reply.raw.destroyed) return reply
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
    let result
    try {
      result = await focus.enqueue({ owner: { type: 'apiKey', id: request.counterparties.key.id }, idempotencyKey, fileName, reportDate, bytes, sha256 }, { signal })
    } catch (err) {
      const failure = importFailure(err, focus.store)
      if (failure) return refuse(uploadGuard, request, reply, failure)
      if (dbDown(request, reply, err, uploadGuard)) return reply
      throw err
    }
    uploadGuard.note(request, { rows: 1 })
    const location = `${COUNTERPARTIES_IMPORTS_URL}/${result.jobId}`
    if (result.status === 'created') return reply.code(202).header('cache-control', 'no-store').header('location', location).send({ jobId: result.jobId, status: 'queued' })
    // Повтор: задание уже есть — отдаём его текущий статус (оно могло уже завершиться).
    let current
    try {
      current = await focus.getJob({ owner: { type: 'apiKey', id: request.counterparties.key.id }, jobId: result.jobId, skipsLimit: 1 })
    } catch (err) {
      if (dbDown(request, reply, err, uploadGuard)) return reply
      throw err
    }
    // Задание убрали по сроку хранения между двумя запросами: пусть клиент повторит запрос — ключ повтора уже свободен.
    if (!current) return refuse(uploadGuard, request, reply, { status: 503, code: DB_UNAVAILABLE, text: DB_UNAVAILABLE_TEXT, retry: BUSY_RETRY_SECONDS })
    return reply.code(200).header('cache-control', 'no-store').header('location', location).send({ jobId: result.jobId, status: current.status, repeated: true })
  }

  // Ошибки разбора тела и прочие, что не поймал сам обработчик: те же { error, code } и no-store, что у остальных ответов.
  const onError = (err, request, reply) => {
    if (err?.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || err?.statusCode === 413) {
      return refuse(uploadGuard, request, reply, { status: 413, code: 'OSP_PAYLOAD_TOO_LARGE', text: TEXT.tooLarge(fileLimit), reason: 'too_large' })
    }
    if (err?.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      return refuse(uploadGuard, request, reply, { status: 415, code: 'OSP_UNSUPPORTED_MEDIA_TYPE', text: TEXT.badType, reason: 'bad_param' })
    }
    if (err?.statusCode && err.statusCode < 500) {
      return refuse(uploadGuard, request, reply, { status: err.statusCode, code: 'OSP_BAD_REQUEST', text: 'Запрос не принят: тело не совпало с заголовками', reason: 'bad_param' })
    }
    request.log.error({ route: request.routeOptions?.url, code: codeOf(err) || err?.name || 'error' }, 'counterparties imports: unhandled')
    return sendError(reply, 500, 'OSP_INTERNAL', TEXT.internal)
  }

  app.register(async (scope) => {
    // Тело — сырые байты: JSON и текст здесь не принимаются. Подходящий тип проверен выше (admit), разбор — любой тип, чтобы выбор решал один код.
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: fileLimit }, (req, body, done) => done(null, body))
    scope.setErrorHandler(onError)

    scope.route({
      method: 'POST', url: COUNTERPARTIES_IMPORTS_URL, exposeHeadRoute: false, bodyLimit: fileLimit,
      config: { access: access.apiKey({ reason: COUNTERPARTIES_IMPORTS_REASON, check: uploadGuard.check(CP_FOCUS_IMPORT) }) },
      onRequest: admit,
      onResponse: uploadGuard.log,
      handler: async (request, reply) => {
        // Клиент ушёл, пока шла проверка до тела (admit вернулся, не заполнив данные загрузки): отвечать некому.
        if (!request.focusUpload?.lease) return reply
        // С этой минуты тело файла держит обработчик: байты и место ключа освободятся, когда ответ закрыт И обработчик закончил (finally ниже).
        const { lease } = request.focusUpload
        lease.hold()
        const releaseSlot = uploadGuard.hold(request)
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
          releaseSlot()
        }
      },
    })

    scope.route({
      method: 'GET', url: COUNTERPARTIES_IMPORT_JOB_URL, exposeHeadRoute: false,
      config: { access: access.apiKey({ reason: COUNTERPARTIES_IMPORT_JOB_REASON, check: readGuard.check(CP_FOCUS_IMPORT) }) },
      onResponse: readGuard.log,
      handler: async (request, reply) => {
        const badRequest = (text) => refuse(readGuard, request, reply, { status: 400, code: 'OSP_BAD_REQUEST', text, reason: 'bad_param' })
        if (!isUuid(request.params?.jobId)) return badRequest(TEXT.jobId)
        const query = GET_QUERY.safeParse(request.query ?? {})
        if (!query.success) return badRequest(TEXT.query)
        const focus = app.focusImport
        if (!focus) return refuse(readGuard, request, reply, { status: 503, code: 'OSP_IMPORT_DISABLED', text: TEXT.disabled, retry: RETRY_AFTER_SECONDS, reason: 'import_disabled' })
        let job
        try {
          job = await focus.getJob({ owner: { type: 'apiKey', id: request.counterparties.key.id }, jobId: request.params.jobId.toLowerCase(), skipsAfter: query.data.skipsAfter ?? 0, skipsLimit: query.data.skipsLimit ?? 100 })
        } catch (err) {
          const failure = importFailure(err, focus.store)
          if (failure) return refuse(readGuard, request, reply, failure)
          if (dbDown(request, reply, err, readGuard)) return reply
          throw err
        }
        if (!job) return refuse(readGuard, request, reply, { status: 404, code: 'OSP_NOT_FOUND', text: TEXT.notFound, reason: 'not_found' })
        readGuard.note(request, { rows: job.skips.items.length })
        return reply.code(200).header('cache-control', 'no-store').send(jobView(job))
      },
    })
  })
}
