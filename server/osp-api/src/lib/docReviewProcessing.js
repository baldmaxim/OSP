// Журнал обработки ИИ корпуса документов заявки ДП/ДС (docs/DOC_REVIEW_API.md, разд. 7): закрытая таблица
// osp_private.doc_check_request_processing (миграция 20270406). Одна запись — заявка × хеш корпуса (corpusHash, lib/docReviewCorpus.js) ×
// ключ API: статус и три даты событий. Только статус и даты (решение Р4 от 22.12.2026): без попыток, текста ошибки и итога ИИ.
//
//   const store = createDocReviewProcessing({ db, isReadOnly, options })
//   await store.record({ requestId, corpusHash, keyId, status, at })   // → { created, changed, record }; бросает ProcessingError
//   await store.requestLog(requestId, { keyId })                        // → { corpusHash, items, truncated } | null (заявки нет)
//   await store.list({ keyId, statuses, since, cursor, limit })         // → { items, next }
//
// Журнал не входит ни в corpusHash, ни в hash пакетов, ни в индекс, ни в историю заявки: таблица отдельная, на таблицах заявок триггеров
// не задевает, внешний ключ на заявку берёт только FOR KEY SHARE. Таблица закрыта (FORCE RLS, политика пропуска служебных операций):
// пишет и читает только osp-api через db.write(null) / db.read(null).
//
// Запись (PUT) — одно событие { status, at }: at — время события по часам той стороны (миллисекунды), обязательно (решение владельца
// 23.12.2026): повтор несёт исходное время, и запоздавший повтор распознаётся, а не получает свежее время сервера. Транзакция:
//   1. pg_advisory_xact_lock по (заявка, ключ) — записи одной заявки от одного ключа идут по очереди, повтор из 10 одновременных PUT
//      создаёт одну строку;
//   2. барьер записи свежей проверкой (isReadOnly({ fresh: true })) → ProcessingError('readonly');
//   3. ключ: действующий ключ портала ровно с разделом doc_review под FOR SHARE, затем срок московским днём отдельной командой (как
//      focusImportStore.js: время берётся после блокировки) → ProcessingError('key_changed'). Ключ, отозванный между проверкой маршрута и
//      записью, ничего не запишет;
//   4. заявка (FOR KEY SHARE: удалить её до конца транзакции нельзя, правкам карточки это не мешает) → ProcessingError('not_found');
//      удалённые и архивные заявки — в охвате выгрузки, запись создаётся;
//   5. время события не раньше создания заявки (с допуском AT_SKEW_MS) → ProcessingError('bad_time', { why: 'before_request' });
//   6. запись (заявка, хеш, ключ) под FOR UPDATE → переход nextState (таблица ниже) → insert / update;
//   7. options.beforeCommit (тесты), затем барьер свежей проверкой ещё раз — до COMMIT.
// Хеш, которого у заявки сейчас нет, принимается: обработка могла закончиться уже после новой загрузки. Актуальность показывает чтение.
//
// Переходы (nextState): текущее \ новое — exported, processing, done, failed:
//   записи нет  — создать при любом событии;
//   exported    — повтор, да, да, да;
//   processing  — конфликт, повтор, да, да;
//   done        — конфликт, да (повторная обработка того же корпуса), повтор, конфликт;
//   failed      — конфликт, да (повтор после сбоя), конфликт, повтор.
// Даты: exported → exportedAt = at; processing → startedAt = at, finishedAt = null; done и failed → finishedAt = at. Повтор (тот же
// статус) ничего не меняет: at игнорируется, updatedAt прежний. Событие с at раньше наибольшей из дат записи — запоздавшее
// (ProcessingError('stale')): запоздавший повтор «в работе» не откатит «обработано». Недопустимый переход — ProcessingError('conflict').
//
// Чтение: журнал заявки — записи всех ключей (решение Р7) с названием ключа (со знаком «@» — null) и признаком mine, новые сверху, не
// больше options.requestLogLimit (1000); текущий corpusHash и записи — из одного снимка (repeatable read). Сводка — по (updated_at, id)
// по возрастанию, курсор — base64url от точного updated_at в микросекундах и id: миллисекунды ответа для курсора не годятся.
import { buildRequestPackage, isUuid, plainName } from './docReviewData.js'
import { CORPUS_HASH_RE } from './docReviewCorpus.js'

export const PROCESSING_STATUSES = Object.freeze(['exported', 'processing', 'done', 'failed'])
// Допуск часов той стороны: событие не позже времени сервера + 5 мин и не раньше создания заявки − 5 мин.
export const AT_SKEW_MS = 5 * 60_000
export const REQUEST_LOG_LIMIT = 1000
export const LIST_LIMIT_DEFAULT = 500
export const LIST_LIMIT_MAX = 1000

const TABLE = 'osp_private.doc_check_request_processing'
// Ошибки схемы (нет таблицы, схемы, колонки, функции): миграция 20270406 не применена — методы журнала отвечают 503, остальное работает.
const SCHEMA_CODES = new Set(['42P01', '3F000', '42703', '42883'])

export class ProcessingError extends Error {
  constructor(kind, details = {}) {
    super(`doc-review processing: ${kind}`)
    this.name = 'ProcessingError'
    this.kind = kind
    Object.assign(this, details)
  }
}

// ── Переходы (без базы) ─────────────────────────────────────────────────────────────────────────────────
const ALLOWED = Object.freeze({
  exported: new Set(['processing', 'done', 'failed']),
  processing: new Set(['done', 'failed']),
  done: new Set(['processing']),
  failed: new Set(['processing']),
})

// record — текущая запись { status, exportedAt, startedAt, finishedAt } (даты — миллисекунды или null) или null; event — { status, at }
// (at — миллисекунды). Возвращает { action: 'create' | 'update' | 'same', next }, где next — новые статус и даты; недопустимый переход —
// { error: 'conflict' }, запоздавшее событие — { error: 'stale' }.
export function nextState(record, event) {
  if (!PROCESSING_STATUSES.includes(event?.status)) throw new TypeError(`nextState: неизвестный статус ${event?.status}`)
  if (!Number.isFinite(event.at)) throw new TypeError('nextState: время события — число миллисекунд')
  const apply = (base) => {
    const next = { status: event.status, exportedAt: base.exportedAt, startedAt: base.startedAt, finishedAt: base.finishedAt }
    if (event.status === 'exported') next.exportedAt = event.at
    else if (event.status === 'processing') { next.startedAt = event.at; next.finishedAt = null }
    else next.finishedAt = event.at
    return next
  }
  if (!record) return { action: 'create', next: apply({ exportedAt: null, startedAt: null, finishedAt: null }) }
  if (record.status === event.status) {
    return { action: 'same', next: { status: record.status, exportedAt: record.exportedAt, startedAt: record.startedAt, finishedAt: record.finishedAt } }
  }
  if (!ALLOWED[record.status]?.has(event.status)) return { error: 'conflict' }
  const latest = Math.max(...[record.exportedAt, record.startedAt, record.finishedAt].filter((v) => v !== null && v !== undefined))
  if (Number.isFinite(latest) && event.at < latest) return { error: 'stale' }
  return { action: 'update', next: apply(record) }
}

// ── Время события ───────────────────────────────────────────────────────────────────────────────────────
// RFC 3339 со смещением (Z или ±чч:мм), доли секунды — любые (отбрасываются до миллисекунд, не округляются). Календарная проверка — по
// полям до смещения: 30 февраля и 24:00 — не время. Возвращает миллисекунды или null.
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?([Zz]|[+-]\d{2}:\d{2})$/
export function parseEventTime(value) {
  if (typeof value !== 'string') return null
  const m = RFC3339.exec(value)
  if (!m) return null
  const [, y, mo, d, h, mi, s, frac = '', zone] = m
  const parts = [y, mo, d, h, mi, s].map(Number)
  const local = Date.UTC(parts[0], parts[1] - 1, parts[2], parts[3], parts[4], parts[5])
  const check = new Date(local)
  if (check.getUTCFullYear() !== parts[0] || check.getUTCMonth() !== parts[1] - 1 || check.getUTCDate() !== parts[2]
    || check.getUTCHours() !== parts[3] || check.getUTCMinutes() !== parts[4] || check.getUTCSeconds() !== parts[5]) return null
  let offset = 0
  if (zone !== 'Z' && zone !== 'z') {
    const oh = Number(zone.slice(1, 3))
    const om = Number(zone.slice(4, 6))
    if (oh > 23 || om > 59) return null
    offset = (zone[0] === '+' ? 1 : -1) * (oh * 60 + om) * 60_000
  }
  const ms = local + Number(frac.padEnd(3, '0').slice(0, 3)) - offset
  return Number.isFinite(ms) ? ms : null
}

// ── Курсор сводки ───────────────────────────────────────────────────────────────────────────────────────
// Непрозрачная строка: base64url от «<микросекунды updated_at>.<id>». Неверный курсор — null (400 у маршрута).
export const encodeCursor = (micros, id) => Buffer.from(`${micros}.${id}`, 'utf8').toString('base64url')
export function decodeCursor(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(value)) return null
  const text = Buffer.from(value, 'base64url').toString('utf8')
  const m = /^(\d{1,17})\.([0-9a-f-]{36})$/.exec(text)
  if (!m || !isUuid(m[2]) || encodeCursor(m[1], m[2]) !== value) return null
  return { micros: m[1], id: m[2] }
}

// ── SQL ─────────────────────────────────────────────────────────────────────────────────────────────────
const ts = (column) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
const ms = (column) => `floor(extract(epoch from ${column}) * 1000)::bigint`
// Поля записи для ответа: r — строка журнала, k — ключ.
const RECORD_COLUMNS = `r.id, r.request_id, r.corpus_hash, r.api_key_id, k.name AS key_name, r.status,
  ${ts('r.exported_at')} AS exported_at, ${ts('r.started_at')} AS started_at, ${ts('r.finished_at')} AS finished_at,
  ${ts('r.created_at')} AS created_at, ${ts('r.updated_at')} AS updated_at`

// Ключ: действующий ключ портала ровно с разделом doc_review — под FOR SHARE: отзыв и правка ключа ждут конца нашей транзакции.
const KEY_LOCK = `select id from osp_private.api_keys
  where id = $1 and source = 'portal' and revoked_at is null and deleted_at is null and scopes = array['doc_review']::text[]
  for share`
// Срок — московским днём по clock_timestamp() после взятия блокировки, отдельной командой (как focusImportStore.js).
const KEY_TERM = `select (expires_on is null or expires_on >= (clock_timestamp() at time zone 'Europe/Moscow')::date) as ok
  from osp_private.api_keys where id = $1`

const toMs = (value) => (value === null || value === undefined ? null : Number(value))
const toIso = (value) => (value === null ? null : new Date(value).toISOString())

function recordView(row, keyId) {
  return {
    requestId: row.request_id,
    corpusHash: row.corpus_hash,
    key: { id: row.api_key_id, name: plainName(row.key_name ?? null), mine: row.api_key_id === keyId },
    status: row.status,
    exportedAt: row.exported_at ?? null,
    startedAt: row.started_at ?? null,
    finishedAt: row.finished_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

// options: beforeCommit(tx), afterKeyCheck(tx) — крючки тестов (afterKeyCheck — после проверки ключа маршрутом, в транзакции до
// блокировки ключа); requestLogLimit — предел журнала заявки; dbOptions — параметры db.read / db.write (сроки операции).
export function createDocReviewProcessing({ db, isReadOnly = () => false, options = {} }) {
  if (!db) throw new Error('docReviewProcessing: нужна db')
  const logLimit = Number.isInteger(options.requestLogLimit) && options.requestLogLimit > 0 ? options.requestLogLimit : REQUEST_LOG_LIMIT
  const dbOptions = options.dbOptions || {}

  const guarded = async (fn) => {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof ProcessingError) throw err
      if (SCHEMA_CODES.has(String(err?.code || ''))) throw new ProcessingError('schema_missing', { cause: err })
      throw err
    }
  }
  const barrier = () => { if (isReadOnly({ fresh: true })) throw new ProcessingError('readonly') }

  async function keyAllowed(tx, keyId) {
    if (!(await tx.query(KEY_LOCK, [keyId])).rowCount) return false
    return (await tx.query(KEY_TERM, [keyId])).rows[0]?.ok === true
  }

  async function record({ requestId, corpusHash, keyId, status, at }) {
    if (!isUuid(requestId) || !isUuid(keyId)) throw new TypeError('docReviewProcessing.record: requestId и keyId — UUID')
    if (!Number.isFinite(at)) throw new TypeError('docReviewProcessing.record: at — время события в миллисекундах')
    if (typeof corpusHash !== 'string' || !CORPUS_HASH_RE.test(corpusHash)) throw new TypeError('docReviewProcessing.record: corpusHash — 64 hex')
    if (!PROCESSING_STATUSES.includes(status)) throw new TypeError(`docReviewProcessing.record: неизвестный статус ${status}`)
    const request = requestId.toLowerCase()
    const key = keyId.toLowerCase()
    barrier()
    return guarded(() => db.write(null, async (tx) => {
      await tx.query("select pg_advisory_xact_lock(hashtextextended('osp:doc-review-processing:' || $1::text || ':' || $2::text, 0))", [request, key])
      barrier()
      await options.afterKeyCheck?.(tx)
      if (!(await keyAllowed(tx, key))) throw new ProcessingError('key_changed')
      const found = (await tx.query(`select ${ms('created_at')} AS created_ms from public.doc_check_requests where id = $1 for key share`, [request])).rows[0]
      if (!found) throw new ProcessingError('not_found')
      const eventAt = at
      if (eventAt < Number(found.created_ms) - AT_SKEW_MS) throw new ProcessingError('bad_time', { why: 'before_request' })

      const current = (await tx.query(`select id, status, ${ms('exported_at')} AS exported_ms, ${ms('started_at')} AS started_ms,
          ${ms('finished_at')} AS finished_ms
        from ${TABLE} where request_id = $1 and corpus_hash = $2 and api_key_id = $3 for update`, [request, corpusHash, key])).rows[0] ?? null
      const step = nextState(current && {
        status: current.status, exportedAt: toMs(current.exported_ms), startedAt: toMs(current.started_ms), finishedAt: toMs(current.finished_ms),
      }, { status, at: eventAt })
      if (step.error) throw new ProcessingError(step.error, { current: current?.status ?? null })

      let row
      if (step.action === 'same') {
        row = (await tx.query(`select ${RECORD_COLUMNS} from ${TABLE} r join osp_private.api_keys k on k.id = r.api_key_id where r.id = $1`, [current.id])).rows[0]
      } else {
        const n = step.next
        const values = [n.status, toIso(n.exportedAt), toIso(n.startedAt), toIso(n.finishedAt)]
        const write = step.action === 'create'
          ? tx.query(`with w as (
                insert into ${TABLE} (request_id, corpus_hash, api_key_id, status, exported_at, started_at, finished_at, created_at, updated_at)
                values ($5, $6, $7, $1, $2::timestamptz, $3::timestamptz, $4::timestamptz, clock_timestamp(), clock_timestamp())
                returning *)
              select ${RECORD_COLUMNS} from w r join osp_private.api_keys k on k.id = r.api_key_id`, [...values, request, corpusHash, key])
          : tx.query(`with w as (
                update ${TABLE} set status = $1, exported_at = $2::timestamptz, started_at = $3::timestamptz, finished_at = $4::timestamptz,
                  updated_at = clock_timestamp()
                where id = $5 returning *)
              select ${RECORD_COLUMNS} from w r join osp_private.api_keys k on k.id = r.api_key_id`, [...values, current.id])
        row = (await write).rows[0]
      }
      await options.beforeCommit?.(tx)
      barrier()
      return { created: step.action === 'create', changed: step.action !== 'same', record: recordView(row, key) }
    }, dbOptions))
  }

  // Журнал заявки: null — заявки нет. Текущий corpusHash — как в пакете (сборка тем же кодом в том же снимке).
  async function requestLog(requestId, { keyId = null } = {}) {
    if (!isUuid(requestId)) return null
    const request = requestId.toLowerCase()
    return guarded(() => db.read(null, async (tx) => {
      const pkg = await buildRequestPackage(tx, request)
      if (!pkg) return null
      const rows = (await tx.query(`select ${RECORD_COLUMNS}
        from ${TABLE} r join osp_private.api_keys k on k.id = r.api_key_id
        where r.request_id = $1
        order by r.updated_at desc, r.id
        limit $2`, [request, logLimit + 1])).rows
      const items = rows.slice(0, logLimit).map((row) => ({ ...recordView(row, keyId), current: row.corpus_hash === pkg.corpusHash }))
      return { corpusHash: pkg.corpusHash, items, truncated: rows.length > logLimit }
    }, { ...dbOptions, repeatableRead: true }))
  }

  // Сводка: statuses — подмножество PROCESSING_STATUSES или null (все); since — миллисекунды или null; cursor — из decodeCursor или null.
  async function list({ keyId = null, statuses = null, since = null, cursor = null, limit = LIST_LIMIT_DEFAULT } = {}) {
    const size = Math.min(Math.max(Number.isInteger(limit) ? limit : LIST_LIMIT_DEFAULT, 1), LIST_LIMIT_MAX)
    return guarded(() => db.read(null, async (tx) => {
      const rows = (await tx.query(`select ${RECORD_COLUMNS}, q.request_number,
          (extract(epoch from r.updated_at) * 1000000)::bigint::text AS updated_us
        from ${TABLE} r
        join osp_private.api_keys k on k.id = r.api_key_id
        join public.doc_check_requests q on q.id = r.request_id
        where ($1::text[] is null or r.status = any ($1::text[]))
          and ($2::timestamptz is null or r.updated_at >= $2::timestamptz)
          and ($3::bigint is null or (r.updated_at, r.id) > ('epoch'::timestamptz + $3::bigint * interval '1 microsecond', $4::uuid))
        order by r.updated_at, r.id
        limit $5`, [statuses, since === null ? null : toIso(since), cursor?.micros ?? null, cursor?.id ?? null, size + 1])).rows
      const page = rows.slice(0, size)
      // Заявка есть всегда (join; запись журнала уходит вместе с ней каскадом), номер — целое.
      const items = page.map((row) => ({ ...recordView(row, keyId), number: Number(row.request_number) }))
      const last = page[page.length - 1]
      return { items, next: rows.length > size && last ? encodeCursor(last.updated_us, last.id) : null }
    }, dbOptions))
  }

  return { record, requestLog, list }
}
