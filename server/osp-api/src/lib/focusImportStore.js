// Хранилище очереди импорта «Контур.Фокус»: весь SQL заданий osp_private.counterparty_focus_import_jobs и атомарное применение
// отчёта к карточкам (этап 2, план §4; этап 3 — второй владелец, сотрудник портала, миграция 20270401). HTTP-маршруты (приём тела,
// права, ответы) — отдельный слой; он вызывает enqueue, getJob и findJobByKey.
//
//   Владелец задания — owner: { type: 'apiKey', id } | { type: 'user', id, authSource, kcIssuer?, kcSubject?, accessGrant? }
//   (authSource — как у сессии: 'password' | 'keycloak'; для 'keycloak' нужны kcIssuer, kcSubject и accessGrant, для 'password' их нет).
//   const store = createFocusImportStore({ db, gate, isReadOnly, now, options, access })
//   await store.enqueue({ owner, idempotencyKey|null, fileName, reportDate, bytes, sha256 }, { signal }) → { status: 'created'|'existing', jobId }
//   await store.getJob({ owner, jobId, skipsAfter, skipsLimit })  → задание владельца или null (чужое и просроченное по сроку хранения — «не найдено»)
//   await store.findJobByKey({ owner, idempotencyKey })           → { jobId, status } | null (в пределах владельца и срока хранения; приём может быть выключен)
//   (чтение — по краткому владельцу { type, id }: способ входа и связь с СУ-10 нужны только постановке и применению)
//   дальше — для воркера: hasWork, claim (отдаёт owner), apply, fail, requeue, extendLease, cleanup, outcome
//
// Ошибки — FocusImportError с машинным кодом (см. FOCUS_IMPORT_ERRORS). Всё, что пишется в базу, идёт через db.write(null, …):
// служебная операция без пользователя; исключение — применение задания сотрудника: карточки пишутся от имени владельца (db.write(who, …),
// auth.uid() в журнале базы — автор), а таблица заданий и права — под отметкой internal; каждая запись воркера проверяет статус running,
// свой токен и действующий срок захвата по clock_timestamp() базы; барьер записи (файл-переключатель) перечитывается без кэша перед записью и
// после последней SQL-команды перед COMMIT (isReadOnly({ fresh: true })), чтобы файл, созданный сразу после последнего DML, откатил транзакцию.
//
// Задание сотрудника применяется, только пока у владельца ДЕЙСТВУЮТ права (этап 3, план §2 п. 2–4): право «Контрагенты: изменение» и учётка —
// по свежему чтению базы под совместными блокировками строк; для входа через СУ-10 ещё допуск связи (идентификатор допуска из задания) и ответ
// СУ-10 «жив» (служебная проверка до блокировки реестра, access.check). Подтверждённый отказ терминален: failed/actor_forbidden, файл очищен,
// карточки не тронуты. Временный сбой (СУ-10 не ответил, блокировка занята) — штатный отложенный повтор, задание не закрывается. Выход из
// системы и конец сессии на уже принятое задание не влияют: решают права и допуск учётки.
// Коды итога задания сотрудника (errorCode): actor_forbidden (права или допуск не действуют), apply_unavailable / apply_busy (лимит отложений
// исчерпан: СУ-10 или база недоступны / блокировки заняты), apply_failed, details_unavailable (расширенные сведения база ещё не принимает: нет
// колонки focus_details — образ раньше миграции 20270405 — или стоит прежний предел размера — раньше 20270410; apply бросает этот код, ставит
// воркер), а также общие для всех владельцев — file_corrupted, attempts_exhausted, коды разбора файла. api_key_invalid — только у заданий ключей API.
// Даты и время из базы читаются только через to_char (ISO): вид date::text и timestamptz зависит от DateStyle сеанса (German, SQL, DMY…), а
// актуальность отчёта решается сравнением строк «ГГГГ-ММ-ДД», и драйвер разбирает лишь ISO-вид времени.
// Журнал сервера: без ключа, байтов файла, значений ячеек и ИНН — только id задания, коды и счётчики.
import crypto from 'node:crypto'
import { DB_COMMIT_UNCERTAIN } from './db.js'
import { moscowToday } from './apiKeys.js'
import { readGrantTx, CHECK_TIMEOUT_MS } from './auth/accessGrants.js'
import { rightsFromRow } from './sectionRights.js'
import { FOCUS_PARSE_LIMITS, reconcileRows, prepareRows, safeFileName } from './focus/index.js'
import { REGISTRY_SERVICE_KEYS } from './focus/reconcile.js'

export const FOCUS_IMPORT_ERRORS = Object.freeze({
  disabled: 'Импорт выключен: флаг не включён или граница выпуска не закрепляет защиту колонок (err.reason)',
  barrier: 'Идёт перенос данных: запись временно недоступна',
  schema_missing: 'Схема «Контур.Фокус» ещё не применена (образ выложен до migrate)',
  conflict: 'Тот же ключ повтора использован с другими данными',
  quota: 'Очередь импорта заполнена (err.scope: key — для этого ключа, user — для этого сотрудника, queue — для всей очереди)',
  busy: 'База занята (блокировка не получена вовремя или взаимная блокировка), повторите позже',
  invalid_request: 'Неверные данные постановки',
  api_key_invalid: 'Ключ API не действует или у него нет права на импорт',
  user_invalid: 'Учётная запись сотрудника не найдена',
  access_unavailable: 'Допуск сотрудника в СУ-10 проверить сейчас нельзя (служебный канал недоступен или срок вышел): применение отложено',
  lease_lost: 'Захват задания потерян: статус, токен или срок уже не те',
  details_unavailable: 'База ещё не принимает расширенные сведения (образ выложен раньше migrate): пакет откатился',
  commit_uncertain: 'Результат записи неизвестен (потеряно подтверждение COMMIT)',
})

export class FocusImportError extends Error {
  constructor(code, extra = null) {
    super(FOCUS_IMPORT_ERRORS[code] ?? code)
    this.name = 'FocusImportError'
    this.code = code
    if (extra) Object.assign(this, extra)
  }
}

const MIB = 1024 * 1024
export const FOCUS_IMPORT_DEFAULTS = Object.freeze({
  maxFileBytes: FOCUS_PARSE_LIMITS.fileBytes, // размер одного файла
  keyActiveJobs: 3, // активных (queued + running) заданий на ключ
  keyActiveBytes: 60 * MIB, // и их файлов
  queueActiveJobs: 10, // активных заданий во всей очереди
  queueActiveBytes: 150 * MIB, // и их файлов
  maxAttempts: 3, // попыток разбора на задание (claim расходует попытку)
  fileReadChunkBytes: 2 * MIB, // порция чтения файла задания при захвате (см. readJobFile)
  retainDays: 30, // срок хранения итога и ключа повтора после завершения
  leaseSeconds: 300, // срок захвата: разбор (≈120 с) + применение + запас
  lockWaitMs: 10_000, // ожидание блокировки таблицы и строк на фазу сверки и записи (lock_timeout)
  applyStatementTimeoutMs: 120_000, // предел одной команды применения
  maxStoredSkips: 20_000, // причин пропуска, хранимых в итоге (счётчики по кодам — всегда полные)
  updateChunk: 500, // карточек в одной команде UPDATE
  candidateChunk: 5000, // ИНН в одном запросе кандидатов
  cleanupBatch: 200,
  maxSkipsPage: 1000,
  accessReserveMs: 30_000, // запас срока захвата на транзакцию применения после проверки допуска в СУ-10
  accessMinCheckMs: 1_000, // меньше — проверку не начинают, задание откладывается
})

// Нет таблицы, столбца или схемы: образ выложен до migrate (или после отката).
const SCHEMA_CODES = new Set(['42P01', '42703', '3F000'])

// Новое значение focus_details в пакетном UPDATE — по виду выгрузки (u.focus_details — часть этой выгрузки текстом JSON; null — колонку не
// менять). Карточка компании: значение заменяется целиком (листы, которых нет в файле, уже перенёс reconcile), ключ registry остаётся прежним.
// Реестр: пишется только ключ registry — неглубоким слиянием с прежней частью, остальное не трогается; записи не было — {version: 2,
// reportDate: null}. Ключи прежней части, которых нет в новой, получают дату в keptDates (прежнюю keptDates, иначе прежнюю reportDate;
// равную дате новой части не пишем) и сохраняют отметки усечения — то же, что mergeRegistryPart в reconcile.js. Слияние — в самом UPDATE:
// полные сведения карточек воркер в память не читает.
const REGISTRY_SERVICE = `array[${REGISTRY_SERVICE_KEYS.map((key) => `'${key}'`).join(', ')}]`
const REGISTRY_MERGED = `(select (p.prev - 'keptDates') || p.next
    || case when k.dates is null then '{}'::jsonb else jsonb_build_object('keptDates', k.dates) end
    || case when k.marks is null then '{}'::jsonb else jsonb_build_object('truncated', coalesce(p.next -> 'truncated', '{}'::jsonb) || k.marks) end
  from (select coalesce(c.focus_details -> 'registry', '{}'::jsonb) as prev, u.focus_details::jsonb as next) p
  cross join lateral (select
    (select jsonb_object_agg(e.key, coalesce(p.prev -> 'keptDates' -> e.key, p.prev -> 'reportDate'))
       from jsonb_object_keys(p.prev) as e(key)
      where not p.next ? e.key and e.key <> all (${REGISTRY_SERVICE})
        and coalesce(p.prev -> 'keptDates' -> e.key, p.prev -> 'reportDate') is distinct from p.next -> 'reportDate') as dates,
    (select jsonb_object_agg(t.key, t.value)
       from jsonb_each(coalesce(p.prev -> 'truncated', '{}'::jsonb)) as t
      where p.prev ? split_part(t.key, '.', 1) and not p.next ? split_part(t.key, '.', 1) and split_part(t.key, '.', 1) <> all (${REGISTRY_SERVICE})) as marks
  ) k)`
const DETAILS_VALUE = Object.freeze({
  company: `coalesce(u.focus_details::jsonb || case when c.focus_details -> 'registry' is not null then jsonb_build_object('registry', c.focus_details -> 'registry') else '{}'::jsonb end, c.focus_details)`,
  registry: `case when u.focus_details is null then c.focus_details else coalesce(c.focus_details, '{"version": 2, "reportDate": null}'::jsonb) || jsonb_build_object('registry', ${REGISTRY_MERGED}) end`,
})
const detailsValue = (kind) => {
  if (!Object.hasOwn(DETAILS_VALUE, kind)) throw new TypeError(`focusImport: неизвестный вид расширенных сведений: ${kind}`)
  return DETAILS_VALUE[kind]
}
// Пакетный UPDATE карточек. Параметры: $1 id[], $2 ogrn[], $3 full_name[], $4 focus_data[] (JSON), $5 дата отчёта, $6 время записи; с расширенными
// сведениями (details — вид выгрузки) ещё $7 focus_details[] (JSON или null: null колонку не меняет). Без них (details не задан — реестровый
// пакет, где ни у одной карточки новых сведений нет) focus_details не упоминается вовсе.
export const updateCardsSql = (details = null) => `update public.counterparties c
                set ogrn = u.ogrn, full_name = u.full_name, focus_data = u.focus_data::jsonb,${details ? ` focus_details = ${detailsValue(details)},` : ''} focus_report_date = $5::date, focus_imported_at = $6::timestamptz
               from unnest($1::uuid[], $2::text[], $3::text[], $4::text[]${details ? ', $7::text[]' : ''}) as u(id, ogrn, full_name, focus_data${details ? ', focus_details' : ''})
              where c.id = u.id and c.deleted_at is null
             returning c.id, (c.focus_imported_at is not null) as ok`
// Пакетный UPDATE ТОЛЬКО расширенных сведений (отчёт карточки новее файла или совпал с ним): $1 id[], $2 focus_details[] (JSON).
// Ни ogrn, ни full_name, ни focus_data, ни дат отчёта в SET нет — стандартный блок остаётся как был.
export const updateDetailsSql = (details) => `update public.counterparties c
                set focus_details = ${detailsValue(details)}
               from unnest($1::uuid[], $2::text[]) as u(id, focus_details)
              where c.id = u.id and c.deleted_at is null
             returning c.id, (c.focus_details is not null) as ok`
// Пакетный UPDATE того, что дописывает выгрузка, не попавшая в стандартный блок (reconcile.js, gaps): $1 id[], $2 ogrn[], $3 full_name[] (null —
// значение не менять), $4 focus_data[] (JSON). Даты отчёта и времени загрузки в SET нет: отчёт карточки остаётся прежним.
export const updateGapsSql = () => `update public.counterparties c
                set focus_data = u.focus_data::jsonb, ogrn = coalesce(u.ogrn, c.ogrn), full_name = coalesce(u.full_name, c.full_name)
               from unnest($1::uuid[], $2::text[], $3::text[], $4::text[]) as u(id, ogrn, full_name, focus_data)
              where c.id = u.id and c.deleted_at is null
             returning c.id, (c.focus_data is not null) as ok`
// Ограничение размера расширенных сведений; прежний предел (20270405) — до миграции 20270410.
const DETAILS_CONSTRAINT = 'counterparties_focus_details_shape'
const DETAILS_OLD_LIMIT = 262144
// Заголовки неизвестных столбцов реестра в итоге задания (контракт §3, §5): только названия, с пределами разбора.
const unknownColumnsOf = (parsed) => (Array.isArray(parsed.unknownColumns) ? parsed.unknownColumns : [])
  .filter((v) => typeof v === 'string').slice(0, 50).map((v) => Array.from(v).slice(0, 100).join(''))
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA256 = /^[0-9a-f]{64}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
// Нижняя граница даты отчёта: год 0000 календарно «верен» для JS, но PostgreSQL отвечает 22008 (после всего тела и 500 клиенту).
export const MIN_REPORT_DATE = '2000-01-01'
const JOBS = 'osp_private.counterparty_focus_import_jobs'
// Столбец владельца по типу (константы — в SQL подставляются только они).
const OWNER_COL = Object.freeze({ apiKey: 'api_key_id', user: 'user_id' })
const AUTH_SOURCES = new Set(['password', 'keycloak'])
const MAX_ISSUER = 2000
// Срок хранения проверяется в самом запросе: запись, чей срок вышел, не видна, даже пока её не убрала фоновая уборка.
const RETAINED = '(retain_until is null or retain_until > clock_timestamp())'
// Пробельные знаки — те же, что в триггере инвалидации (20270330).
const WS = String.raw`[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+`

// Ключ: действующий (портал, не отозван, не удалён) с правом на импорт — под FOR SHARE: отзыв и правка прав ждут конца нашей транзакции.
const KEY_LOCK = `select id from osp_private.api_keys
  where id = $1 and source = 'portal' and revoked_at is null and deleted_at is null
    and scopes @> array['counterparties_focus_import']::text[]
  for share`
// Срок — московским днём по clock_timestamp() ПОСЛЕ взятия блокировки отдельной командой: условие в той же команде вычислилось бы до
// блокировки (при ожидании отзыв перечитывается, а время — нет), и ключ, истёкший в полночь за время ожидания, прошёл бы.
const KEY_TERM = `select (expires_on is null or expires_on >= (clock_timestamp() at time zone 'Europe/Moscow')::date) as ok
  from osp_private.api_keys where id = $1`
// Права владельца задания: раздел и наличие таблиц (в учебных базах тестов их может не быть — как в sectionRights.js).
const RIGHTS_SECTION = 'counterparties'
const RIGHTS_TABLES = `select to_regclass('public.role_permissions') is not null as rp, to_regclass('public.superadmins') is not null as sa`
const ISO_DATE = (col) => `to_char(${col}, 'YYYY-MM-DD')`
const ISO_TS = (col) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`

// Активное задание (для квот): ещё можно взять в работу (остались попытки) либо сейчас обрабатывается под действующим сроком захвата.
// Просроченное running без остатка попыток (служба упала на последней попытке) и ожидающее без попыток уборка закроет, а место не держит.
const ACTIVE = `status in ('queued', 'running') and (attempts < max_attempts or (status = 'running' and lease_expires_at > clock_timestamp()))`
const LEASE_OK = `status = 'running' and lease_token = $2 and lease_expires_at > clock_timestamp()`

function validDate(text) {
  if (typeof text !== 'string' || !DATE.test(text)) return false
  const d = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text
}

const chunks = (list, size) => {
  const out = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

// Владелец задания: проверка и приведение к одному виду. Ошибка формы — invalid_request (why называет поле): владельца собирает код
// маршрута из данных сессии или ключа, неверная форма — ошибка кода, а не клиента.
// read: true — владелец для чтения (getJob, findJobByKey): достаточно { type, id }; способ входа и связь с СУ-10 для выборки не нужны (читает
// владелец по id, а не по входу), лишние поля игнорируются. Постановка и применение требуют полной формы.
export function normalizeFocusOwner(owner, { read = false } = {}) {
  const bad = (why) => new FocusImportError('invalid_request', { why })
  if (!owner || typeof owner !== 'object') throw bad('owner')
  const uuid = (v) => typeof v === 'string' && UUID.test(v)
  if (read) {
    if (owner.type === 'apiKey' || owner.type === 'user') {
      if (!uuid(owner.id)) throw bad(owner.type === 'apiKey' ? 'api_key_id' : 'user_id')
      return { type: owner.type, id: owner.id }
    }
    throw bad('owner')
  }
  if (owner.type === 'apiKey') {
    if (!uuid(owner.id)) throw bad('api_key_id')
    return { type: 'apiKey', id: owner.id }
  }
  if (owner.type === 'user') {
    if (!uuid(owner.id)) throw bad('user_id')
    if (!AUTH_SOURCES.has(owner.authSource)) throw bad('owner_auth_source')
    if (owner.authSource === 'keycloak') {
      if (typeof owner.kcIssuer !== 'string' || owner.kcIssuer.length < 1 || owner.kcIssuer.length > MAX_ISSUER) throw bad('owner_kc_issuer')
      if (!uuid(owner.kcSubject)) throw bad('owner_kc_subject')
      if (!uuid(owner.accessGrant)) throw bad('owner_access_grant')
      return { type: 'user', id: owner.id, authSource: 'keycloak', kcIssuer: owner.kcIssuer, kcSubject: owner.kcSubject, accessGrant: owner.accessGrant }
    }
    if (owner.kcIssuer != null || owner.kcSubject != null || owner.accessGrant != null) throw bad('owner_fields')
    return { type: 'user', id: owner.id, authSource: 'password', kcIssuer: null, kcSubject: null, accessGrant: null }
  }
  throw bad('owner')
}

// Владелец из строки задания (столбцы api_key_id, user_id, owner_*).
const ownerOfRow = (row) => (row.api_key_id
  ? { type: 'apiKey', id: row.api_key_id }
  : { type: 'user', id: row.user_id, authSource: row.owner_auth_source, kcIssuer: row.owner_kc_issuer, kcSubject: row.owner_kc_subject, accessGrant: row.owner_access_grant })

// access — для заданий сотрудников со входом через СУ-10 (создаёт createFocusImport; без него такие задания откладываются, а не применяются):
//   { grants: createAccessGrants({ sessions }), check({ issuer, subject, userId, timeoutMs }) → 'allowed' | 'denied' | 'unavailable' }
export function createFocusImportStore({ db, gate, isReadOnly = () => false, now = Date.now, log = null, options = {}, access = null }) {
  if (!db || !gate) throw new Error('focusImportStore: нужны db и gate')
  const o = { ...FOCUS_IMPORT_DEFAULTS, ...options }
  // Ключ может быть записью с блокировкой FOR SHARE на всё время транзакции, поэтому берётся и в постановке, и в применении одним порядком:
  // сначала блокировка и права, потом срок.
  async function keyAllowed(tx, keyId) {
    if (!(await tx.query(KEY_LOCK, [keyId])).rowCount) return false
    return (await tx.query(KEY_TERM, [keyId])).rows[0]?.ok === true
  }

  // Сотрудник: учётка существует. Строка берётся под KEY SHARE (как сама вставка задания по внешнему ключу): удаление учётки
  // ждёт конца транзакции постановки и затем убирает задание каскадом. Права сотрудника (раздел «Контрагенты», изменение) проверяет
  // маршрут до постановки, а воркер — при применении; здесь они не дублируются.
  async function userAllowed(tx, userId) {
    return (await tx.query('select id from auth.users where id = $1 for key share', [userId])).rowCount > 0
  }

  // Любая ошибка базы «нет схемы», «блокировка не получена» (55P03) и «взаимная блокировка» (40P01: база откатила транзакцию, повтор безопасен) —
  // коды хранилища (busy — штатный повтор позже); остальное — как есть (недоступность базы и т. п.).
  async function guarded(fn) {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof FocusImportError) throw err
      if (SCHEMA_CODES.has(String(err?.code || ''))) throw new FocusImportError('schema_missing')
      if (err?.code === '55P03' || err?.code === '40P01') throw new FocusImportError('busy')
      throw err
    }
  }
  // Свежая проверка барьера: файл читается сейчас, а не из секундного кэша.
  const barrier = () => { if (isReadOnly({ fresh: true })) throw new FocusImportError('barrier') }
  const requireOpen = () => {
    const g = gate.resolve()
    if (!g.ok) throw new FocusImportError('disabled', { reason: g.reason })
  }

  // ── Постановка ────────────────────────────────────────────────────────────────────────────────────────
  async function enqueue(input, { signal } = {}) {
    const { owner: rawOwner, idempotencyKey = null, fileName, reportDate, bytes, sha256 } = input ?? {}
    const bad = (why) => new FocusImportError('invalid_request', { why })
    const owner = normalizeFocusOwner(rawOwner)
    const col = OWNER_COL[owner.type]
    if (idempotencyKey !== null && (typeof idempotencyKey !== 'string' || idempotencyKey.length < 1 || idempotencyKey.length > 200)) throw bad('idempotency_key')
    if (typeof fileName !== 'string') throw bad('file_name')
    if (!validDate(reportDate) || reportDate < MIN_REPORT_DATE) throw bad('report_date')
    if (reportDate > moscowToday(now())) throw bad('report_date_future')
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > o.maxFileBytes) throw bad('bytes')
    if (typeof sha256 !== 'string' || !SHA256.test(sha256) || crypto.createHash('sha256').update(bytes).digest('hex') !== sha256) throw bad('sha256')
    const name = safeFileName(fileName)
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify([sha256, reportDate, name])).digest('hex')

    requireOpen()
    barrier()
    const run = () => db.write(null, async (tx) => {
      // Общий замок постановки: квоты и повтор проверяются на одном и том же состоянии, параллельные постановки идут по очереди.
      await tx.query("select pg_advisory_xact_lock(hashtextextended('osp:counterparty-focus-import:enqueue', 0))")
      requireOpen()
      barrier() // после ожидания замка: переключатель мог появиться, пока ждали
      if (owner.type === 'apiKey') {
        if (!(await keyAllowed(tx, owner.id))) throw new FocusImportError('api_key_invalid')
      } else if (!(await userAllowed(tx, owner.id))) {
        throw new FocusImportError('user_invalid')
      }
      if (idempotencyKey !== null) {
        // Срок хранения итога истёк — ключ повтора свободен. Повтор ищется только у того же владельца (тип и id), до квот.
        await tx.query(`delete from ${JOBS} where ${col} = $1 and idempotency_key = $2 and retain_until is not null and retain_until <= clock_timestamp()`,
          [owner.id, idempotencyKey])
        const same = (await tx.query(`select id, request_fingerprint from ${JOBS} where ${col} = $1 and idempotency_key = $2`, [owner.id, idempotencyKey])).rows[0]
        if (same) {
          if (same.request_fingerprint !== fingerprint) throw new FocusImportError('conflict')
          return { status: 'existing', jobId: same.id }
        }
      }
      // Квота владельца (сотрудник — те же значения, что ключ) и общие квоты очереди (оба типа владельцев вместе).
      const q = (await tx.query(`select count(*) filter (where ${col} = $1)::int as own_jobs,
          coalesce(sum(file_size) filter (where ${col} = $1), 0)::bigint as own_bytes,
          count(*)::int as all_jobs, coalesce(sum(file_size), 0)::bigint as all_bytes
        from ${JOBS} where ${ACTIVE}`, [owner.id])).rows[0]
      if (q.own_jobs + 1 > o.keyActiveJobs || Number(q.own_bytes) + bytes.length > o.keyActiveBytes) {
        throw new FocusImportError('quota', { scope: owner.type === 'apiKey' ? 'key' : 'user' })
      }
      if (q.all_jobs + 1 > o.queueActiveJobs || Number(q.all_bytes) + bytes.length > o.queueActiveBytes) throw new FocusImportError('quota', { scope: 'queue' })
      const row = (await tx.query(`insert into ${JOBS}
          (api_key_id, user_id, owner_auth_source, owner_kc_issuer, owner_kc_subject, owner_access_grant,
           idempotency_key, request_fingerprint, report_date, file_name, file_sha256, file_size, file_bytes, max_attempts)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10, $11, $12, $13, $14) returning id`,
      [owner.type === 'apiKey' ? owner.id : null, owner.type === 'user' ? owner.id : null, owner.authSource ?? null, owner.kcIssuer ?? null,
        owner.kcSubject ?? null, owner.accessGrant ?? null, idempotencyKey, idempotencyKey === null ? null : fingerprint, reportDate, name, sha256,
        bytes.length, bytes, o.maxAttempts])).rows[0]
      barrier() // после записи, до COMMIT — свежим чтением файла
      return { status: 'created', jobId: row.id }
    }, { signal, reportCommitUncertain: true })
    try {
      return await guarded(run)
    } catch (err) {
      if (err?.code !== DB_COMMIT_UNCERTAIN) throw err
      // Подтверждение COMMIT потеряно: с ключом повтора исход читается по нему, без ключа — неизвестен.
      if (idempotencyKey !== null) {
        const found = await guarded(() => db.read(null, async (tx) => (await tx.query(
          `select id from ${JOBS} where ${col} = $1 and idempotency_key = $2 and request_fingerprint = $3`, [owner.id, idempotencyKey, fingerprint])).rows[0]))
        if (found) return { status: 'created', jobId: found.id }
      }
      throw new FocusImportError('commit_uncertain')
    }
  }

  // ── Чтение задания владельцем ──────────────────────────────────────────────────────────────────────────
  // Только своё задание (тип и id владельца) и только в пределах срока хранения: срок проверяется в запросе, независимо от уборки.
  async function getJob({ owner: rawOwner, jobId, skipsAfter = 0, skipsLimit = 100 }) {
    const owner = normalizeFocusOwner(rawOwner, { read: true })
    if (typeof jobId !== 'string' || !UUID.test(jobId)) return null
    const after = Number.isSafeInteger(skipsAfter) && skipsAfter > 0 ? skipsAfter : 0
    const limit = Number.isSafeInteger(skipsLimit) ? Math.min(Math.max(skipsLimit, 1), o.maxSkipsPage) : 100
    const row = await guarded(() => db.read(null, async (tx) => (await tx.query(
      `select id, status, ${ISO_DATE('report_date')} as report_date, file_name, file_size, attempts, max_attempts,
         ${ISO_TS('created_at')} as created_at, ${ISO_TS('started_at')} as started_at, ${ISO_TS('finished_at')} as finished_at, error_code,
         case when status = 'succeeded' then result - 'skips' end as result,
         case when status = 'succeeded' then coalesce(jsonb_array_length(result -> 'skips'), 0) else 0 end as skips_total,
         case when status = 'succeeded' then (select coalesce(jsonb_agg(t.e order by t.n), '[]'::jsonb)
           from jsonb_array_elements(result -> 'skips') with ordinality as t(e, n) where t.n > $3::bigint and t.n <= $3::bigint + $4::bigint) else '[]'::jsonb end as skips
       from ${JOBS} where id = $1 and ${OWNER_COL[owner.type]} = $2 and ${RETAINED}`, [jobId, owner.id, after, limit])).rows[0]))
    if (!row) return null
    const total = Number(row.skips_total)
    return {
      id: row.id,
      status: row.status,
      reportDate: row.report_date,
      fileName: row.file_name,
      fileSize: row.file_size,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      createdAt: row.created_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      errorCode: row.error_code,
      result: row.result,
      skips: {
        total,
        items: row.skips.map(([r, code, field]) => ({ row: r, code, field })),
        nextAfter: after + limit < total ? after + limit : null,
      },
    }
  }

  // Задание владельца по ключу повтора: { jobId, status } или null. Работает при выключенном приёме (клиент, потерявший ответ на постановку,
  // находит своё задание и после выключения приёма); чужие ключи и задания вне срока хранения не видны.
  async function findJobByKey({ owner: rawOwner, idempotencyKey }) {
    const owner = normalizeFocusOwner(rawOwner, { read: true })
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 1 || idempotencyKey.length > 200) return null
    const row = await guarded(() => db.read(null, async (tx) => (await tx.query(
      `select id, status from ${JOBS} where ${OWNER_COL[owner.type]} = $1 and idempotency_key = $2 and ${RETAINED}`, [owner.id, idempotencyKey])).rows[0]))
    return row ? { jobId: row.id, status: row.status } : null
  }

  // ── Захват ────────────────────────────────────────────────────────────────────────────────────────────
  // Есть ли что брать: ожидающее задание, чей срок ожидания наступил, либо просроченное running с остатком попыток.
  const hasWork = () => guarded(() => db.read(null, async (tx) => (await tx.query(
    `select exists (select 1 from ${JOBS} where attempts < max_attempts
        and ((status = 'queued' and not_before <= clock_timestamp()) or (status = 'running' and lease_expires_at <= clock_timestamp()))) as work`)).rows[0].work))

  // Файл задания читается порциями SUBSTRING по bytea в той же транзакции захвата (строка заблокирована нашим UPDATE, токен свой), а не
  // столбцом целиком: драйвер получает bytea текстом (hex), и файл в 25 МиБ одним значением давал всплеск памяти процесса ≈11× от размера
  // (замер 2026-12-18: VmHWM +275 МиБ). Порциями hex-строка и её копии занимают память только на размер порции. Итог проверяется: размер
  // и SHA-256 должны совпасть с принятыми при постановке; иначе файл повреждён при хранении — null (задание закрывает claim).
  async function readJobFile(tx, row) {
    const size = row.file_size
    const chunk = Math.max(1, Math.floor(o.fileReadChunkBytes))
    const out = Buffer.allocUnsafe(size)
    const hash = crypto.createHash('sha256')
    for (let offset = 0; offset < size;) {
      const want = Math.min(chunk, size - offset)
      const part = (await tx.query(`select substring(file_bytes from $2::int for $3::int) as part from ${JOBS} where id = $1`, [row.id, offset + 1, want])).rows[0]?.part
      if (!Buffer.isBuffer(part) || part.length !== want) return null
      part.copy(out, offset)
      hash.update(part)
      offset += want
    }
    return hash.digest('hex') === row.file_sha256 ? out : null
  }

  // Атомарно берёт одно задание (FOR UPDATE SKIP LOCKED): новый токен, срок захвата, attempts + 1. → задание с файлом и владельцем
  // (owner — в виде, который принимает normalizeFocusOwner; у задания сотрудника с входом СУ-10 — издатель, субъект и допуск при постановке) или null.
  // Файл, не прошедший проверку размера и хэша, закрывает задание (failed/file_corrupted, попытка израсходована) и даёт null: иначе
  // повреждённое первое по очереди задание захватывалось бы снова и снова.
  const claim = () => guarded(async () => {
    requireOpen()
    barrier()
    return db.write(null, async (tx) => {
      const row = (await tx.query(
        `with next as (
           select id from ${JOBS}
            where attempts < max_attempts
              and ((status = 'queued' and not_before <= clock_timestamp()) or (status = 'running' and lease_expires_at <= clock_timestamp()))
            order by created_at, id
            limit 1
            for update skip locked)
         update ${JOBS} j set status = 'running', lease_token = gen_random_uuid(),
           lease_expires_at = clock_timestamp() + make_interval(secs => $1::int), attempts = j.attempts + 1, started_at = clock_timestamp()
          from next where j.id = next.id
         returning j.id, j.api_key_id, j.user_id, j.owner_auth_source, j.owner_kc_issuer, j.owner_kc_subject, j.owner_access_grant,
           ${ISO_DATE('j.report_date')} as report_date, j.file_name, j.file_size, j.file_sha256, j.attempts, j.max_attempts,
           j.lease_token, ${ISO_TS('j.lease_expires_at')} as lease_expires_at, coalesce((j.result ->> 'deferrals')::int, 0) as deferrals`, [o.leaseSeconds])).rows[0]
      if (!row) { barrier(); return null }
      const bytes = await readJobFile(tx, row)
      if (bytes === null) {
        const closed = await failInTx(tx, { id: row.id, leaseToken: row.lease_token }, 'file_corrupted')
        log?.warn?.({ job: row.id, written: closed }, 'focus import: файл задания не прошёл проверку размера и хэша, задание закрыто')
        barrier()
        return null
      }
      barrier() // после последней SQL-команды перед COMMIT
      return {
        id: row.id,
        owner: ownerOfRow(row),
        reportDate: row.report_date,
        fileName: row.file_name,
        bytes,
        attempts: row.attempts,
        maxAttempts: row.max_attempts,
        leaseToken: row.lease_token,
        leaseExpiresAt: row.lease_expires_at,
        deferrals: row.deferrals,
      }
    })
  })

  // Конец задания ошибкой: файл очищается, итог хранится retainDays. false — захват уже не наш (запись не сделана).
  async function failInTx(tx, job, code) {
    const res = await tx.query(
      `update ${JOBS} set status = 'failed', error_code = $3, file_bytes = null, result = null, finished_at = clock_timestamp(),
         retain_until = clock_timestamp() + make_interval(days => $4::int), lease_token = null, lease_expires_at = null
       where id = $1 and ${LEASE_OK}`, [job.id, job.leaseToken, code, o.retainDays])
    return res.rowCount === 1
  }
  const fail = (job, code) => guarded(() => {
    barrier()
    return db.write(null, async (tx) => {
      const ok = await failInTx(tx, job, String(code).slice(0, 100))
      barrier()
      return ok
    })
  })

  // Вернуть задание в очередь с задержкой: временный сбой разбора (попытка потрачена) или отложенный повтор (попытка возвращается,
  // счётчик отложений растёт) и остановка службы (попытка возвращается). false — захват уже не наш.
  const requeue = (job, { delayMs = 0, refund = false, deferral = false } = {}) => guarded(() => {
    barrier()
    return db.write(null, async (tx) => {
      const res = await tx.query(
        `update ${JOBS} set status = 'queued', not_before = clock_timestamp() + make_interval(secs => $3::float8 / 1000),
           lease_token = null, lease_expires_at = null,
           attempts = case when $4::boolean then greatest(attempts - 1, 0) else attempts end,
           result = case when $5::boolean then jsonb_build_object('deferrals', coalesce((result ->> 'deferrals')::int, 0) + 1) else result end
         where id = $1 and ${LEASE_OK}`, [job.id, job.leaseToken, Math.max(0, Math.round(delayMs)), refund, deferral])
      barrier()
      return res.rowCount === 1
    })
  })

  // Продлить срок захвата (воркер повторяет применение в процессе и ждёт блокировок дольше прежнего срока): только своему действующему
  // захвату, срок не сокращается. false — захват уже не наш.
  const extendLease = (job, seconds = o.leaseSeconds) => guarded(() => {
    barrier()
    return db.write(null, async (tx) => {
      const res = await tx.query(
        `update ${JOBS} set lease_expires_at = greatest(lease_expires_at, clock_timestamp() + make_interval(secs => $3::int))
         where id = $1 and ${LEASE_OK}`, [job.id, job.leaseToken, seconds])
      barrier()
      return res.rowCount === 1
    })
  })

  // Терминальный статус задания (для разрешения потери ответа после COMMIT) или null, пока оно не завершено.
  const outcome = (jobId) => guarded(() => db.read(null, async (tx) => {
    const row = (await tx.query(`select status, error_code from ${JOBS} where id = $1`, [jobId])).rows[0]
    return row && (row.status === 'succeeded' || row.status === 'failed') ? { status: row.status, errorCode: row.error_code } : null
  }))

  // ── Применение ────────────────────────────────────────────────────────────────────────────────────────
  // Кандидаты — неудалённые карточки по ИНН файла: точное совпадение (без пробельных знаков) или историческая форма записи
  // (все цифры равны ИНН либо ИНН стоит отдельным числом, как SAME_INN в lib/auth/signup.js). Статус карточки не важен.
  // Блок отчёта (небольшой) читается у всех: из него берутся поля, которых в файле нет, и по нему сравнивается содержание той же даты. Из
  // расширенных сведений (details — вид выгрузки; не задан — в файле их нет, запрос их не упоминает) читается только своя часть:
  //   company — прежняя часть карточки компании без ключа registry (для слияния листов и сравнения; в файле одна компания);
  //   registry — дата части реестра и сама часть лишь при той же дате: полные сведения всех карточек в память не читаются.
  // Безопасно до миграции 20270405: to_jsonb(c) -> 'focus_details' без колонки даёт NULL, а не 42703 (по имени к колонке обращается только
  // запись). nullif: у строки с пустой колонкой to_jsonb даёт JSON null, а вычесть ключ из скаляра jsonb нельзя.
  async function fetchCandidates(tx, inns, reportDate, { details = null } = {}) {
    const found = new Map()
    const extra = details === 'company'
      ? { column: `nullif(to_jsonb(c) -> 'focus_details', 'null'::jsonb) - 'registry' as "focusDetails"`, join: '', values: [] }
      : details === 'registry'
        ? {
          column: `case when r.part is not null then jsonb_build_object('registry',
             case when r.part ->> 'reportDate' = $3 then r.part else jsonb_build_object('reportDate', r.part -> 'reportDate') end) end as "focusDetails"`,
          join: `\n         cross join lateral (select to_jsonb(c) -> 'focus_details' -> 'registry' as part offset 0) r`,
          values: [reportDate],
        }
        : null
    for (const part of chunks(inns, o.candidateChunk)) {
      const trimmed = part.map((inn) => inn.replace(/^0+/, ''))
      const rows = (await tx.query(
        `select c.id, c.inn, c.kpp, c.ogrn, c.full_name as "fullName", ${ISO_DATE('c.focus_report_date')} as "focusReportDate",
           c.focus_data as "focusData"${extra ? `,
           ${extra.column}` : ''}
         from public.counterparties c${extra?.join ?? ''}
         where c.deleted_at is null and c.inn is not null
           and (regexp_replace(c.inn, '${WS}', '', 'g') = any($1::text[])
             or regexp_replace(c.inn, '[^0-9]', '', 'g') = any($1::text[])
             or exists (select 1 from regexp_matches(c.inn, '[0-9]+', 'g') as m(t) where ltrim(m.t[1], '0') = any($2::text[])))`,
        [part, trimmed, ...(extra?.values ?? [])])).rows
      for (const r of rows) found.set(r.id, r)
    }
    return [...found.values()]
  }

  // ── Задание сотрудника: допуск и права владельца ───────────────────────────────────────────────────────
  // Закрыть задание отказом владельцу (терминально): файл очищен, карточки не тронуты. lease_lost — захват уже не наш (в том числе задание
  // исчезло вместе с учёткой: каскад по user_id).
  async function refuseOwner(job, code) {
    if (!(await fail(job, code))) throw new FocusImportError('lease_lost')
    return { outcome: 'failed', code }
  }

  // Допуск связи, прочитанный ДО проверки в СУ-10 (без блокировок), остаток срока захвата по часам базы и сама служебная проверка — вне
  // транзакции записи: сеть не держит ни реестр карточек, ни строку задания. Решения:
  //   • связи нет, она другого пользователя, допуск закрыт или идентификатор не тот, что при постановке → actor_forbidden сразу (СУ-10 не спрашиваем:
  //     допуск, закрытый отзывом, после возврата доступа не оживает; новое задание ставится при новом допуске);
  //   • СУ-10 ответил «нет» → СНАЧАЛА фиксируется отзыв (revokeGrantTx в своей транзакции, expectedGrant — допуск, прочитанный до проверки:
  //     запоздалый ответ допуск, восстановленный входом за время проверки, не закрывает, stale), потом actor_forbidden;
  //   • СУ-10 не ответил (нет канала, срок, сбой) → access_unavailable: штатный отложенный повтор, задание не закрывается и допуск не трогается.
  // → null (можно применять: решающая проверка — в транзакции применения) | результат отказа задания.
  async function ssoPrecheck(job, owner, signal) {
    requireOpen()
    barrier()
    const pre = await guarded(() => db.read(null, async (tx) => {
      await tx.mark('internal')
      const lease = (await tx.query(
        `select floor(extract(epoch from (lease_expires_at - clock_timestamp())) * 1000)::bigint as left_ms from ${JOBS} where id = $1 and ${LEASE_OK}`,
        [job.id, job.leaseToken])).rows[0]
      if (!lease) return null
      return { leftMs: Number(lease.left_ms), link: await readGrantTx(tx, owner.kcIssuer, owner.kcSubject) }
    }, { signal }))
    if (!pre) throw new FocusImportError('lease_lost')
    const link = pre.link
    // В базе нет колонок допуска (миграция 20270402 не применена): допуск проверить нечем — не отказ, а отложенный повтор (после migrate заработает).
    if (link?.legacy) throw new FocusImportError('access_unavailable')
    if (!grantHolds(link, owner)) return refuseOwner(job, 'actor_forbidden')
    // Срок проверки вписан в остаток захвата: после неё должна поместиться транзакция применения.
    const timeoutMs = Math.min(CHECK_TIMEOUT_MS, pre.leftMs - o.accessReserveMs)
    if (!access?.check || !(timeoutMs >= o.accessMinCheckMs)) throw new FocusImportError('access_unavailable')
    const verdict = await access.check({ issuer: owner.kcIssuer, subject: owner.kcSubject, userId: owner.id, timeoutMs })
    if (verdict === 'allowed') return null
    if (verdict !== 'denied') throw new FocusImportError('access_unavailable')
    // Отметку входа не ставим: её ставит только модуль входа (lib/auth/**) — readGrantTx и revokeGrantTx делают это сами.
    const revoked = await guarded(() => db.write(null,
      (tx) => access.grants.revokeGrantTx(tx, owner.kcIssuer, owner.kcSubject, 'sso_access_revoked', { expectedGrant: link.grant }), { signal }))
    log?.warn?.({ job: job.id, closed: revoked?.stale ? false : Boolean(revoked) }, 'focus import: СУ-10 не подтвердил доступ сотрудника, задание закрыто')
    return refuseOwner(job, 'actor_forbidden')
  }

  // Допуск связи действует для этого задания: связь есть, принадлежит владельцу, не закрыта (revokedAt === null), идентификатор допуска — тот,
  // что запомнило задание (правило потребителей, accessGrants.js).
  const grantHolds = (link, owner) => Boolean(link) && link.userId === owner.id && link.revokedAt === null
    && String(owner.accessGrant).toLowerCase() === link.grant

  // Права владельца на изменение карточек — СВЕЖИМ чтением базы (не из кэша sectionRights: его срок до 30 с), по правилам osp_can / sectionRights
  // (rightsFromRow). Строки, дающие право (роль и учётка, права роли, запись суперадминистратора), берутся FOR SHARE NOWAIT: отзыв и правка прав ждут
  // конца транзакции применения (после коммита отзыв законен), занятая такой правкой строка — 55P03 → отложенный повтор. Блокировку НЕ ждём:
  // применение держит строку задания, а удаление учётки каскадом держит учётку и ждёт эту строку. Отметка internal — на входе и на выходе.
  async function mayEditCounterpartiesTx(tx, userId) {
    await tx.mark('internal')
    const t = (await tx.query(RIGHTS_TABLES)).rows[0]
    const roles = (await tx.query('select role, counterparty_id, is_approved, is_blocked from public.user_roles where user_id = $1 for share nowait', [userId])).rows
    const row = roles.length === 1 ? { ...roles[0], perms: {} } : null
    if (row && t.rp) {
      for (const p of (await tx.query(
        `select section, coalesce(can_view, false) as v, coalesce(can_edit, false) as e from public.role_permissions
          where role = $1 and section = $2 for share nowait`, [row.role, RIGHTS_SECTION])).rows) row.perms[p.section] = [p.v === true, p.e === true]
    }
    const superadmin = t.sa ? (await tx.query('select 1 from public.superadmins where user_id = $1 for share nowait', [userId])).rowCount > 0 : false
    return rightsFromRow(row, superadmin)?.can(RIGHTS_SECTION, 'edit') === true
  }

  // Решающая проверка владельца в транзакции применения (после блокировки реестра и строки задания): для входа через СУ-10 — связь FOR SHARE NOWAIT
  // и допуск (порядок блокировок: связь, затем роль и права), затем права. false — подтверждённый отказ (задание закрывается actor_forbidden).
  async function ownerMayApplyTx(tx, owner) {
    if (owner.authSource === 'keycloak') {
      const link = await readGrantTx(tx, owner.kcIssuer, owner.kcSubject, { lock: 'share' })
      // Колонок допуска нет (20270402 не применена): решение о человеке не принято — откат применения и отложенный повтор, а не отказ.
      if (link?.legacy) throw new FocusImportError('access_unavailable')
      if (!grantHolds(link, owner)) return false
    }
    return mayEditCounterpartiesTx(tx, owner.id)
  }

  // Применение разобранного файла одной транзакцией: пакет карточек, итог задания и очистка файла публикуются вместе.
  // → { outcome: 'succeeded', counts } | { outcome: 'failed', code } (задание закрыто, карточки не тронуты: api_key_invalid — ключ перестал
  // действовать; actor_forbidden — у сотрудника-владельца больше нет права или допуска). job.owner — из claim.
  // Задание сотрудника: вход через СУ-10 — сначала проверка допуска и ответа СУ-10 до блокировки реестра (ssoPrecheck), затем в транзакции —
  // связь, учётка и право под блокировками (ownerMayApplyTx); карточки пишутся от имени сотрудника (автор в журнале базы), таблица заданий и
  // права читаются под отметкой internal.
  // Ошибки: busy (не получена блокировка таблицы, связи или прав, занята строка карточки — повтор с задержкой), access_unavailable (СУ-10 не
  // ответил — отложенный повтор), lease_lost, barrier, disabled, schema_missing, details_unavailable, commit_uncertain.
  async function apply(job, parsed, { signal } = {}) {
    const owner = normalizeFocusOwner(job?.owner)
    const { matchableInns } = prepareRows(parsed.rows)
    if (owner.type === 'user' && owner.authSource === 'keycloak') {
      const refused = await ssoPrecheck(job, owner, signal)
      if (refused) return refused
    }
    const who = owner.type === 'user' ? { userId: owner.id, email: '' } : null
    const run = () => db.write(who, async (tx) => {
      requireOpen()
      barrier()
      // С пользователем транзакция начинается под отметкой «от имени вошедшего»; задания, права и связи читаются служебно, а автор записи в
      // журнале базы — auth.uid() из контекста транзакции.
      if (who) await tx.mark('internal')
      // Таблица закрывается от вставок, правок и удалений на время сверки и записи; чтение остаётся. Ожидание ограничено.
      await tx.query("select set_config('lock_timeout', $1, true)", [String(o.lockWaitMs)])
      await tx.query('lock table public.counterparties in share row exclusive mode')
      // Строка задания: захват должен быть действующим на момент получения блокировок (часы базы).
      const own = (await tx.query(`select id from ${JOBS} where id = $1 and ${LEASE_OK} for update`, [job.id, job.leaseToken])).rowCount
      if (!own) throw new FocusImportError('lease_lost')
      if (owner.type === 'apiKey') {
        // Ключ: срок (московский день по clock_timestamp()), отзыв, удаление и право на импорт — после взятия блокировки.
        if (!(await keyAllowed(tx, owner.id))) {
          if (!(await failInTx(tx, job, 'api_key_invalid'))) throw new FocusImportError('lease_lost')
          barrier()
          return { outcome: 'failed', code: 'api_key_invalid' }
        }
      } else if (!(await ownerMayApplyTx(tx, owner))) {
        // Сотрудник: права и допуск проверены после блокировки реестра и держатся (FOR SHARE) до конца транзакции — отзыв, пришедший позже,
        // ждёт коммита и законно не влияет на уже применённый пакет. Отказ окончателен: файл очищен, карточки не тронуты.
        await tx.mark('internal')
        if (!(await failInTx(tx, job, 'actor_forbidden'))) throw new FocusImportError('lease_lost')
        barrier()
        return { outcome: 'failed', code: 'actor_forbidden' }
      }
      // Журнал базы: записи об изменении карточек этой транзакции называют задание (osp.focus_import_job, миграция 20270401).
      await tx.query("select set_config('osp.focus_import_job', $1, true)", [job.id])
      // Кандидаты читаются здесь, под блокировкой таблицы: ничего не может измениться до конца транзакции. Решения принимаются заново.
      const kind = parsed.kind ?? 'registry'
      const hasDetails = kind === 'company' || parsed.rows.some((r) => r.details)
      const cards = await fetchCandidates(tx, matchableInns, job.reportDate, { details: hasDetails ? kind : null })
      const plan = reconcileRows({ rows: parsed.rows, reportDate: job.reportDate, cards, jobId: job.id, fileName: job.fileName, sheet: parsed.sheet, kind })
      // Карточки пакета: целиком обновляемые (отчёт и сведения) и те, где отчёт новее файла или совпал (пишутся сведения и пустые поля
      // блока). Блокируются вместе.
      const ids = [...new Set([...plan.updates, ...plan.detailsOnly, ...plan.gaps].map((u) => u.cardId))].sort()
      if (ids.length > 0) {
        // Строки карточек пакета — по порядку id, без ожидания: занято «Обменом справочников» — откат и повтор с задержкой,
        // иначе он, держа строку и ожидая записи в таблицу, и мы, держа таблицу и ожидая строку, заблокировали бы друг друга.
        const locked = await tx.query(
          'select id from public.counterparties where id = any($1::uuid[]) and deleted_at is null order by id for no key update nowait', [ids])
        if (locked.rowCount !== ids.length) throw new Error('focusImport: карточка пакета исчезла под блокировкой таблицы')
        barrier() // перед пакетным UPDATE
        // Время записи — одно на пакет; строкой ISO (Date через драйвер не гоняем: его разбор зависит от DateStyle сеанса).
        const importedAt = plan.updates.length > 0 ? (await tx.query(`select ${ISO_TS('clock_timestamp()')} as t`)).rows[0].t : null
        const byId = new Map(plan.updates.map((u) => [u.cardId, u]))
        let written = 0
        for (const part of chunks([...byId.keys()].sort(), o.updateChunk)) {
          const items = part.map((id) => byId.get(id))
          // inn и kpp в SET нет: триггер инвалидации (BEFORE UPDATE OF inn, kpp) обнулил бы только что записанный отчёт.
          // Расширенные сведения (focus_details) — тем же UPDATE (updateCardsSql). Реестровый пакет, где писать их не нужно, колонку не
          // упоминает. Нет колонки или стоит прежний предел — пакет откатится, а apply переведёт ошибку в details_unavailable (ниже).
          const details = kind === 'company' || items.some((u) => u.focusDetails) ? kind : null
          const res = await tx.query(
            updateCardsSql(details),
            [part, items.map((u) => u.ogrn), items.map((u) => u.fullName), items.map((u) => JSON.stringify(u.focusData)), job.reportDate, importedAt,
              ...(details ? [items.map((u) => (u.focusDetails ? JSON.stringify(u.focusDetails) : null))] : [])])
          if (res.rowCount !== part.length || res.rows.some((r) => r.ok !== true)) throw new Error('focusImport: запись карточек не подтверждена (RETURNING)')
          written += res.rowCount
        }
        if (written !== plan.updates.length) throw new Error('focusImport: записано не столько карточек, сколько решено')
        // Одни сведения: отчёт карточки не трогается (ни focus_data, ни дата, ни время загрузки, ни ОГРН с наименованием). Версия карточки (updated_at)
        // сдвигается, как при любой правке, — вкладка перечитает отчёт. Пустые поля блока дописываются отдельным UPDATE ниже.
        const detailsById = new Map(plan.detailsOnly.map((u) => [u.cardId, u]))
        let writtenDetails = 0
        for (const part of chunks([...detailsById.keys()].sort(), o.updateChunk)) {
          const res = await tx.query(updateDetailsSql(kind), [part, part.map((id) => JSON.stringify(detailsById.get(id).focusDetails))])
          if (res.rowCount !== part.length || res.rows.some((r) => r.ok !== true)) throw new Error('focusImport: запись сведений не подтверждена (RETURNING)')
          writtenDetails += res.rowCount
        }
        if (writtenDetails !== plan.detailsOnly.length) throw new Error('focusImport: записано не столько сведений, сколько решено')
        const gapsById = new Map(plan.gaps.map((u) => [u.cardId, u]))
        for (const part of chunks([...gapsById.keys()].sort(), o.updateChunk)) {
          const items = part.map((id) => gapsById.get(id))
          const res = await tx.query(updateGapsSql(),
            [part, items.map((u) => u.ogrn), items.map((u) => u.fullName), items.map((u) => JSON.stringify(u.focusData))])
          if (res.rowCount !== part.length || res.rows.some((r) => r.ok !== true)) throw new Error('focusImport: запись пустых полей отчёта не подтверждена (RETURNING)')
        }
      }
      const skips = plan.skips.slice(0, o.maxStoredSkips)
      const unknownColumns = unknownColumnsOf(parsed)
      const result = {
        v: 1,
        sheet: parsed.sheet ?? null,
        rows: plan.counts.rows,
        updated: plan.counts.updated,
        unchanged: plan.counts.unchanged,
        skipped: plan.counts.skippedRows,
        // Только ненулевые. detailsUpdated — карточки, где записаны одни сведения без отчёта (отчёт карточки новее файла или совпал): строка
        // остаётся в unchanged или skipped. warned — карточки, записанные с замечаниями разбора. unknownColumns — заголовки реестра, которых
        // разбор не знает.
        ...(plan.counts.detailsUpdated > 0 ? { detailsUpdated: plan.counts.detailsUpdated } : {}),
        ...(plan.counts.warned > 0 ? { warned: plan.counts.warned } : {}),
        ...(unknownColumns.length > 0 ? { unknownColumns } : {}),
        codes: plan.counts.byCode,
        skipsTruncated: plan.skips.length > skips.length,
        missingOptional: parsed.missingOptional ?? [],
        skips: skips.map((s) => [s.row, s.code, s.field]),
      }
      // Финализация: ровно одно running-задание с нашим токеном и действующим сроком; иначе откат всего пакета.
      const fin = await tx.query(
        `update ${JOBS} set status = 'succeeded', result = $3::jsonb, file_bytes = null, error_code = null, finished_at = clock_timestamp(),
           retain_until = clock_timestamp() + make_interval(days => $4::int), lease_token = null, lease_expires_at = null
         where id = $1 and ${LEASE_OK}`, [job.id, job.leaseToken, JSON.stringify(result), o.retainDays])
      if (fin.rowCount !== 1) throw new FocusImportError('lease_lost')
      barrier() // после последней SQL-команды, до COMMIT — свежим чтением файла
      return { outcome: 'succeeded', counts: { ...plan.counts, skippedEntries: plan.skips.length } }
    }, { signal, statementTimeoutMs: o.applyStatementTimeoutMs, reportCommitUncertain: true })
    try {
      return await guarded(async () => {
        try {
          return await run()
        } catch (err) {
          if (await detailsUnsupported(err)) throw new FocusImportError('details_unavailable')
          throw err
        }
      })
    } catch (err) {
      if (err?.code === DB_COMMIT_UNCERTAIN) throw new FocusImportError('commit_uncertain')
      throw err
    }
  }

  // Применение отвергнуто потому, что база ещё не готова к расширенным сведениям (образ выложен раньше migrate): колонки focus_details нет
  // (42703 с её именем) или ограничение формы ещё с прежним пределом 262144 байт (20270410 не применена). Транзакция уже откатилась, поэтому
  // предел читается отдельно. Тот же отказ при новом пределе — настоящая ошибка данных (apply_failed).
  async function detailsUnsupported(err) {
    if (err?.code === '42703') return /focus_details/.test(String(err.message))
    if (err?.code !== '23514' || err.constraint !== DETAILS_CONSTRAINT) return false
    const def = await db.read(null, async (tx) => (await tx.query(
      `select pg_get_constraintdef(oid) as def from pg_constraint where conrelid = to_regclass('public.counterparties') and conname = $1`,
      [DETAILS_CONSTRAINT])).rows[0]?.def)
    return String(def ?? '').includes(String(DETAILS_OLD_LIMIT))
  }

  // ── Уборка ────────────────────────────────────────────────────────────────────────────────────────────
  // Задание с исчерпанными попытками (просроченное running либо ожидающее) → failed с очисткой файла (одна команда); завершённые задания после retain_until
  // удаляются. Карточек не касается. Барьер останавливает уборку.
  const cleanup = () => guarded(async () => {
    barrier()
    return db.write(null, async (tx) => {
      const failed = await tx.query(
        `update ${JOBS} set status = 'failed', error_code = 'attempts_exhausted', file_bytes = null, result = null, finished_at = clock_timestamp(),
           retain_until = clock_timestamp() + make_interval(days => $1::int), lease_token = null, lease_expires_at = null
         where id in (select id from ${JOBS} where attempts >= max_attempts
                        and (status = 'queued' or (status = 'running' and lease_expires_at <= clock_timestamp()))
                      order by created_at limit $2 for update skip locked)`, [o.retainDays, o.cleanupBatch])
      const removed = await tx.query(
        `delete from ${JOBS} where id in (select id from ${JOBS} where status in ('succeeded', 'failed') and retain_until <= clock_timestamp()
                                          order by retain_until limit $1 for update skip locked)`, [o.cleanupBatch])
      barrier()
      return { failed: failed.rowCount, removed: removed.rowCount }
    })
  })

  return Object.freeze({ options: o, enqueue, getJob, findJobByKey, hasWork, claim, apply, fail, requeue, extendLease, outcome, cleanup, log })
}
