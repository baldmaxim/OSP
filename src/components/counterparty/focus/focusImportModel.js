// Модель импорта выгрузки «Контур.Фокус» (.xlsx) — реестра «Мои контрагенты» или карточки одной компании — без React и без сети: дата отчёта
// по правилу приёма сервера, отпечаток содержимого (SHA-256), попытки отправки в sessionStorage, тексты кодов итога, разбор страниц причин пропуска.
// Серверная сторона — server/osp-api/src/routes/counterpartiesImports.js (parseUploadHeaders), docs/COUNTERPARTIES_API.md §7.
import { generateUUID } from '../../../utils/uuid.js'

export const MAX_FILE_BYTES = 25 * 1024 * 1024
export const MAX_FILE_NAME_CHARS = 200
export const MIN_REPORT_DATE = '2000-01-01'
// Окно повтора: ключ и итог на сервере хранятся 30 суток после завершения; клиент отсчитывает от первой отправки — с запасом в меньшую сторону.
export const RETRY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
export const ATTEMPTS_KEY = 'osp:focusImportAttempts'
export const ATTEMPTS_PER_USER_MAX = 20
export const SKIPS_PAGE = 100

// Имя реестровой выгрузки: «Мои_контрагенты-ГГГГ-ММ-ДД.xlsx»; детальной (карточка компании): «<название>-<ОГРН 13 или ОГРНИП 15 цифр>-ГГГГ-ММ-ДД.xlsx».
// Второй шаблон — тот же регэксп, что на сервере (routes/counterpartiesImports.js; контракт .local/focus-details-contract-2026-12-22.md §2).
const NAME_DATE = /^Мои_контрагенты-(\d{4})-(\d{2})-(\d{2})\.xlsx$/
const COMPANY_NAME_DATE = /^.+-(\d{13}|\d{15})-(\d{4})-(\d{2})-(\d{2})\.xlsx$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

// ── Дата отчёта ─────────────────────────────────────────────────────────────────────────────────────────

/** Календарная дата «ГГГГ-ММ-ДД» без сдвигов: 2026-02-30 — не дата. */
export function isValidDate(text) {
  if (typeof text !== 'string' || !DATE.test(text)) return false
  const parsed = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text
}

/** Имя файла, как его принимает сервер: NFC без крайних пробелов (macOS отдаёт имена в NFD). */
export const normalizeFileName = (name) => String(name ?? '').normalize('NFC').trim()

/**
 * Дата из имени утверждённого вида: «Мои_контрагенты-ГГГГ-ММ-ДД.xlsx» (реестр) или «<название>-<ОГРН>-ГГГГ-ММ-ДД.xlsx» (карточка компании).
 * @returns {string | null | undefined} undefined — имя другого вида (даты в нём нет); null — вид тот, но такой даты не существует.
 */
export function dateFromFileName(name) {
  const clean = normalizeFileName(name)
  const registry = NAME_DATE.exec(clean)
  const company = registry ? null : COMPANY_NAME_DATE.exec(clean)
  const parts = registry ? registry.slice(1, 4) : company ? company.slice(2, 5) : null
  if (!parts) return undefined
  const date = parts.join('-')
  return isValidDate(date) ? date : null
}

/** Сегодняшний день по Москве, «ГГГГ-ММ-ДД». */
export function moscowToday(now = Date.now()) {
  return new Date(now + 3 * 3600_000).toISOString().slice(0, 10)
}

/** → текст отказа или null, если дата принимается сервером (не в будущем по московскому дню, не раньше 2000-01-01). */
export function reportDateProblem(date, today) {
  if (!date) return 'Укажите дату отчёта'
  if (!isValidDate(date)) return 'Дата отчёта — существующий календарный день'
  if (date < MIN_REPORT_DATE) return 'Дата отчёта не может быть раньше 01.01.2000'
  if (date > today) return 'Дата отчёта не может быть в будущем'
  return null
}

/** Имя файла по правилам приёма: не пустое, до 200 знаков, без пути и невидимых знаков, расширение .xlsx. → текст отказа или null. */
export function fileNameProblem(name) {
  const clean = normalizeFileName(name)
  if (!clean) return 'У файла нет имени'
  if ([...clean].length > MAX_FILE_NAME_CHARS) return `Имя файла длиннее ${MAX_FILE_NAME_CHARS} знаков`
  if (INVISIBLE.test(clean) || clean.includes('/') || clean.includes('\\') || /^\.+$/.test(clean)) return 'В имени файла есть недопустимые знаки'
  if (!/\.xlsx$/i.test(clean)) return 'Нужен файл XLSX (выгрузка «Мои контрагенты» или карточка компании из Контур.Фокуса)'
  return null
}

/** ГГГГ-ММ-ДД → ДД.ММ.ГГГГ (как показывает портал). */
export const formatDate = (iso) => (isValidDate(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : String(iso ?? ''))

// ── Отпечаток содержимого ───────────────────────────────────────────────────────────────────────────────

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('')

/** SHA-256 в hex. data — ArrayBuffer или Uint8Array. */
export async function sha256Hex(data, subtle = globalThis.crypto?.subtle) {
  if (!subtle) throw new Error('В этом браузере нет криптографии для проверки файла')
  return hex(await subtle.digest('SHA-256', data))
}

/** Отпечаток операции: файл (его хеш), дата отчёта и имя. Тот же файл с другой датой или именем — другая попытка. */
export function fingerprintOf({ fileHash, reportDate, fileName }, subtle) {
  return sha256Hex(new TextEncoder().encode(`${fileHash}\n${reportDate}\n${normalizeFileName(fileName)}`), subtle)
}

// ── Попытки отправки в sessionStorage ───────────────────────────────────────────────────────────────────
// { v: 1, users: { [userId]: { [fingerprint]: { key, fingerprint, fileName, reportDate, fileSize, firstSentAt, jobId, finished } } } }.
// finished — null | 'succeeded' | 'failed' | 'gone': задание дошло до окончательного итога (или итог уже не хранится).
// refusedCode — код отказа сервера, если он не принял файл до создания задания (квота, занят…): такую попытку при открытии окна
// возвращают как «не принято» без поиска по ключу; пока файл не отправят снова, поле остаётся.
// Хранятся только метаданные: ни самого файла, ни его содержимого, ни отметки CSRF.

/**
 * @param {{storage?: {getItem: Function, setItem: Function} | null, userId: string | null, now?: () => number, uuid?: () => string, windowMs?: number, key?: string}} options
 *   storage — sessionStorage; нет, не читается или не пишется (приватный режим, переполнение) — попытки живут в памяти этого хранилища попыток.
 *   Один экземпляр на ход импорта и учётку: у каждого экземпляра своя память, и повтор через другой экземпляр прежнего ключа не увидит.
 */
export function createAttemptStore({ storage = null, userId, now = Date.now, uuid = generateUUID, windowMs = RETRY_WINDOW_MS, key = ATTEMPTS_KEY } = {}) {
  let memory = { v: 1, users: {} }
  // Хранилище недоступно: источник истины — память (после первого сбоя чтения или записи возврата к хранилищу нет).
  let inMemory = !storage
  const owner = String(userId ?? '')
  const load = () => {
    if (inMemory) return memory
    let raw
    try { raw = storage.getItem(key) } catch { inMemory = true; return memory }
    try {
      const parsed = raw ? JSON.parse(raw) : null
      if (parsed && parsed.v === 1 && parsed.users && typeof parsed.users === 'object' && !Array.isArray(parsed.users)) return parsed
    } catch { /* повреждённую запись начинаем заново */ }
    return { v: 1, users: {} }
  }
  const fresh = (record) => record && typeof record.key === 'string' && typeof record.fingerprint === 'string' && now() - Number(record.firstSentAt) < windowMs
  const mine = (all) => {
    const map = all.users[owner]
    const out = {}
    if (map && typeof map === 'object') for (const [fingerprint, record] of Object.entries(map)) if (fresh(record)) out[fingerprint] = record
    return out
  }
  const save = (all, map) => {
    const entries = Object.entries(map).sort((a, b) => Number(b[1].firstSentAt) - Number(a[1].firstSentAt)).slice(0, ATTEMPTS_PER_USER_MAX)
    all.users[owner] = Object.fromEntries(entries)
    memory = all
    if (inMemory) return
    try { storage.setItem(key, JSON.stringify(all)) } catch { inMemory = true }
  }
  return {
    /** Попытка перед POST: прежняя (тот же файл и дата в окне повтора, итога ещё нет) или новая с новым ключом повтора. */
    begin({ fingerprint, fileName, reportDate, fileSize }) {
      const all = load()
      const map = mine(all)
      const old = map[fingerprint]
      // Завершённое задание повторно не отдаётся: повторный выбор файла после итога (например, карточку завели в реестр) — новое задание.
      if (old && !old.finished) return { ...old, reused: true }
      const record = { key: `cpf-${uuid()}`, fingerprint, fileName: normalizeFileName(fileName), reportDate, fileSize: Number(fileSize) || 0, firstSentAt: now(), jobId: null, finished: null }
      map[fingerprint] = record
      save(all, map)
      return { ...record, reused: false }
    },
    get(fingerprint) {
      const record = mine(load())[fingerprint]
      return record ? { ...record } : null
    },
    update(fingerprint, patch) {
      const all = load()
      const map = mine(all)
      if (!map[fingerprint]) return null
      map[fingerprint] = { ...map[fingerprint], ...patch }
      save(all, map)
      return { ...map[fingerprint] }
    },
    forget(fingerprint) {
      const all = load()
      const map = mine(all)
      if (!map[fingerprint]) return
      delete map[fingerprint]
      save(all, map)
    },
    /** Незавершённые попытки этой учётки, от старых к новым. */
    unfinished() {
      return Object.values(mine(load())).filter((record) => !record.finished).sort((a, b) => a.firstSentAt - b.firstSentAt).map((record) => ({ ...record }))
    },
  }
}

// ── Ошибки отправки ─────────────────────────────────────────────────────────────────────────────────────

/** Отказы сессии с кодом 403 (внутренний API): нужен повторный вход или действие пользователя, запрос отвергнут до тела. */
export const SESSION_403_CODES = new Set(['OSP_SSO_REAUTH_REQUIRED', 'OSP_CSRF', 'OSP_PASSWORD_CHANGE_REQUIRED', 'OSP_ACCOUNT_DISABLED', 'OSP_SESSION_REQUIRED'])

// Отказы, при которых задание точно не создано (проверки до тела и квоты): повтор безопасен, ключ остаётся.
const REFUSED_CODES = new Set(['OSP_IMPORT_DISABLED', 'OSP_READONLY', 'OSP_SCHEMA_MISSING', 'OSP_FOCUS_UNAVAILABLE', 'OSP_SSO_CHECK_UNAVAILABLE', 'OSP_BUSY', 'OSP_IMPORT_QUOTA', 'OSP_RATE_LIMIT'])

/**
 * Что делать с ошибкой POST:
 *   'session'   — сессия сменилась или закончилась: остановить, ничего не повторять;
 *   'conflict'  — ключ уже занят другими данными: попытку забыть, выбрать файл заново;
 *   'rejected'  — запрос не принят из-за файла, даты или прав: повтор тем же запросом бесполезен;
 *   'refused'   — сервер отказал до создания задания (приём выключен, квота, занят): повторить позже тем же ключом;
 *   'uncertain' — ответа нет или он не подтвердил запись: неизвестно, принят ли файл (искать по ключу).
 */
export function classifyUploadError(error) {
  const status = error?.status
  const code = error?.code
  if (error?.idle) return 'refused'
  if (status === 409 && code === 'OSP_SESSION_MISMATCH') return 'session'
  if (status === 409 && code === 'OSP_IDEMPOTENCY_CONFLICT') return 'conflict'
  if (status === 401) return 'session'
  if (status === 403 && SESSION_403_CODES.has(code)) return 'session'
  if (status === 403) return 'rejected'
  if (status === 429) return 'refused'
  if (REFUSED_CODES.has(code)) return 'refused'
  if (error?.network || code === 'invalid_response' || status === 408 || (typeof status === 'number' && status >= 500)) return 'uncertain'
  return 'rejected'
}

// ── Итог задания ────────────────────────────────────────────────────────────────────────────────────────

export const JOB_ERROR_TEXT = {
  not_zip: 'Файл не удалось прочитать как книгу XLSX. Выгрузите файл из Контур.Фокуса заново («Мои контрагенты» или карточку компании) и выберите его ещё раз.',
  not_xlsx: 'Файл не удалось прочитать как книгу XLSX. Выгрузите файл из Контур.Фокуса заново («Мои контрагенты» или карточку компании) и выберите его ещё раз.',
  zip_unsupported: 'Файл повреждён или сохранён в неподдерживаемом виде. Выгрузите отчёт заново.',
  zip_limit: 'Файл превышает допустимые пределы разбора. Выгрузите отчёт заново без лишних данных.',
  xml_invalid: 'Файл повреждён. Выгрузите его из Контур.Фокуса заново.',
  xml_limit: 'Файл превышает допустимые пределы разбора. Выгрузите отчёт заново без лишних данных.',
  cells_limit: 'В файле слишком много ячеек для разбора. Выгрузите отчёт заново.',
  result_too_large: 'Итог разбора слишком велик. Выгрузите отчёт заново.',
  sheet_missing: 'В файле нет ни листа «Список организаций» (выгрузка «Мои контрагенты»), ни листа «Сводка и история» (карточка компании). Загрузите выгрузку Контур.Фокуса без правок листов.',
  company_inn_missing: 'В листе «Сводка и история» нет ИНН компании или он указан неверно. Выгрузите карточку компании из Контур.Фокуса заново, не правя лист.',
  company_too_large: 'Расширенные сведения о компании в файле слишком велики для хранения. Сообщите администратору портала имя файла и номер задания.',
  sheet_ambiguous: 'В файле несколько листов «Список организаций». Загрузите выгрузку «Мои контрагенты» без правок листа.',
  header_missing: 'В файле нет обязательного столбца («ИНН», «Статус» или «Автоматическая проверка»). Выгрузите отчёт заново, не переименовывая столбцы.',
  header_duplicate: 'В файле повторяется столбец одного поля. Выгрузите отчёт заново, не переименовывая столбцы.',
  parse_memory: 'Файл слишком тяжёлый для разбора; повтор того же файла не поможет. Сообщите администратору портала имя файла и номер задания.',
  parse_timeout: 'Разбор файла не уложился в срок. Повторите позже; если повторяется — сообщите администратору портала имя файла и номер задания.',
  parse_crashed: 'Разбор файла прервался. Повторите позже; если повторяется — сообщите администратору портала имя файла и номер задания.',
  apply_busy: 'Карточки реестра или права были заняты другими операциями слишком долго: задание не применено, карточки не изменены. Повторите загрузку позже.',
  apply_unavailable: 'Проверка прав или база данных были недоступны слишком долго: задание не применено, карточки не изменены. Повторите загрузку позже.',
  details_unavailable: 'Расширенные сведения карточки компании база пока не принимает: портал обновляется. Повторите загрузку позже.',
  apply_failed: 'База отклонила запись. Карточки не изменены. Сообщите администратору портала номер задания.',
  attempts_exhausted: 'Попытки обработки закончились без итога (служба перезапускалась или шёл перенос данных). Повторите загрузку.',
  file_corrupted: 'Принятый файл повредился при хранении. Повторите загрузку; если повторяется — сообщите администратору портала номер задания.',
  actor_forbidden: 'К моменту применения права или допуск перестали действовать: право правки контрагентов снято, учётка заблокирована, допуск СУ-10 закрыт или сменился либо СУ-10 ответил «нет». Карточки не изменены. Войдите заново или обратитесь к администратору портала.',
}
export const JOB_ERROR_FALLBACK = 'Файл не обработан (код ошибки сервера не распознан). Карточки не изменены. Сообщите администратору портала номер задания.'

/** Текст ошибки задания по errorCode; неизвестный код — общий текст с кодом. */
export function jobErrorText(code) {
  if (typeof code === 'string' && JOB_ERROR_TEXT[code]) return JOB_ERROR_TEXT[code]
  return typeof code === 'string' && /^[a-zA-Z0-9_:-]{1,80}$/.test(code) ? `${JOB_ERROR_FALLBACK} Код: ${code}.` : JOB_ERROR_FALLBACK
}

/** Поля выгрузки (server/osp-api/src/lib/focus/fields.js) → название столбца. */
export const FIELD_LABEL = {
  name: 'Краткое наименование',
  inn: 'ИНН',
  kpp: 'КПП',
  ogrn: 'ОГРН',
  fullName: 'Полное наименование',
  status: 'Статус',
  registeredOn: 'Дата образования',
  liquidatedOn: 'Дата ликвидации',
  okvedName: 'Основной вид деятельности',
  okvedCode: 'Код ОКВЭД',
  smeCategory: 'Категория МСП',
  staff: 'Численность',
  authorizedCapital: 'Уставный капитал',
  financeYear: 'Отчётный год',
  balance: 'Баланс',
  revenue: 'Выручка',
  netProfit: 'Чистая прибыль (убыток)',
  enforcementAmount: 'Исполнительные производства, сумма',
  enforcementCount: 'Исполнительные производства, число',
  defendantAmount: 'Ответчик, сумма',
  defendantCount: 'Ответчик, число',
  plaintiffAmount: 'Истец, сумма',
  plaintiffCount: 'Истец, число',
  checks: 'Автоматическая проверка',
  otherInfo: 'Другая информация',
}

export const SKIP_TEXT = {
  // Ошибки карточки компании файла целиком (JOB_ERROR_TEXT): здесь — на случай, если сервер назовёт их причиной пропуска строки.
  company_inn_missing: 'В листе «Сводка и история» нет ИНН компании или он указан неверно',
  company_too_large: 'Расширенные сведения о компании слишком велики для хранения',
  inn_missing: 'В строке нет ИНН',
  inn_duplicate: 'Тот же ИНН встречается в файле несколько раз — ни одна из таких строк не применена',
  card_not_found: 'В реестре нет карточки с таким ИНН',
  card_ambiguous: 'В реестре несколько карточек с таким ИНН (или рядом есть карточка с этим ИНН в другой записи)',
  card_historical_form: 'Точной карточки нет, ИНН найден только в старой записи — исправьте ИНН в реестре',
  kpp_mismatch: 'КПП в файле и в карточке различаются',
  ogrn_mismatch: 'ОГРН в файле и в карточке различаются',
  report_older: 'В карточке уже есть отчёт с более поздней датой',
  same_date_conflict: 'В карточке отчёт той же даты, но другого содержания',
  formula_cell: 'В ячейке формула, а нужно значение',
  cell_error: 'В ячейке ошибка Excel',
}

const fieldName = (field) => (field && FIELD_LABEL[field]) || field || null

/** Причина пропуска строки → текст. Неизвестный код — общий текст. field — поле, к которому относится причина (или null). */
export function skipReasonText(code, field = null) {
  if (typeof code !== 'string') return 'Строка пропущена (причина не указана)'
  if (SKIP_TEXT[code]) {
    const name = (code === 'formula_cell' || code === 'cell_error') ? fieldName(field) : null
    return name ? `${SKIP_TEXT[code]} (столбец «${name}»)` : SKIP_TEXT[code]
  }
  const invalid = /^(.+)_invalid$/.exec(code)
  if (invalid) return `Значение в столбце «${fieldName(invalid[1])}» не принято`
  const lost = /^(.+)_digits_lost$/.exec(code)
  if (lost) return `В столбце «${fieldName(lost[1])}» потеряны цифры (например, ведущий нуль): укажите значение текстом`
  return 'Причина пропуска не распознана'
}

/** Записи пропусков { row, code, field } → строки по порядку номеров, у каждой — все причины. Подряд идущие записи одной строки сливаются. */
export function groupSkipsByRow(items) {
  const groups = []
  for (const item of Array.isArray(items) ? items : []) {
    const last = groups[groups.length - 1]
    const reason = { code: item.code, field: item.field ?? null, text: skipReasonText(item.code, item.field) }
    if (last && last.row === item.row) last.reasons.push(reason)
    else groups.push({ row: item.row, reasons: [reason] })
  }
  return groups
}

/** Сводка по кодам: { code: count } → [{ code, count, text }] по убыванию числа. */
export function codeSummary(codes) {
  return Object.entries(codes && typeof codes === 'object' ? codes : {})
    .filter(([, count]) => Number(count) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]) || a[0].localeCompare(b[0]))
    .map(([code, count]) => ({ code, count: Number(count), text: skipReasonText(code, null) }))
}

/**
 * Пояснение к успешному итогу (отличается от ошибки файла): что произошло, когда обновлено ноль карточек.
 * @returns {{tone: 'success' | 'neutral' | 'warning', text: string}}
 */
export function successNote(result) {
  const updated = Number(result?.updated) || 0
  const unchanged = Number(result?.unchanged) || 0
  const skipped = Number(result?.skipped) || 0
  // Расширенные сведения детальной выгрузки пишутся со своей датой и без отчёта карточки (в ней отчёт новее файла или совпал с ним).
  const detailsUpdated = Number(result?.detailsUpdated) || 0
  if (updated > 0) {
    const details = detailsUpdated > 0 ? ` Расширенные сведения обновлены в карточках: ${detailsUpdated}.` : ''
    return { tone: 'success', text: `Отчёты Контур.Фокуса обновлены в карточках: ${updated}.${details}` }
  }
  if (detailsUpdated > 0) {
    return { tone: 'success', text: `Расширенные сведения обновлены в карточках: ${detailsUpdated}. Отчёт карточки не менялся: в ней уже есть отчёт той же или более поздней даты.` }
  }
  if (unchanged > 0 && skipped === 0) return { tone: 'neutral', text: 'Файл обработан без ошибок, изменений нет: во всех найденных карточках уже есть такой отчёт.' }
  return { tone: 'warning', text: 'Файл прочитан без ошибок, но ни одна карточка не обновлена. Причины пропуска строк — ниже; файл менять не нужно, если строки не относятся к реестру.' }
}

/**
 * Замечания к успешному итогу (result.warned и result.unknownColumns приходят только ненулевыми): сколько карточек записано с замечаниями
 * разбора и какие столбцы выгрузки не распознаны.
 * @returns {{key: 'warned' | 'unknownColumns', text: string}[]}
 */
export function resultNotes(result) {
  const notes = []
  const warned = Number(result?.warned) || 0
  if (warned > 0) {
    notes.push({ key: 'warned', text: `Записано с замечаниями: ${warned}. Сами замечания — на вкладке «Контур.Фокус» карточки, в подвкладке «Реквизиты».` })
  }
  const columns = (Array.isArray(result?.unknownColumns) ? result.unknownColumns : []).filter((c) => typeof c === 'string' && c.trim() !== '')
  if (columns.length > 0) {
    notes.push({ key: 'unknownColumns', text: `Незнакомые столбцы: ${columns.map((c) => `«${c}»`).join(', ')}. Их значения не загружены.` })
  }
  return notes
}

/** Страница причин из ответа GET /imports/{jobId}: { items, nextAfter, total }. */
export function skipsPage(job) {
  const skips = job?.skips
  return {
    items: Array.isArray(skips?.items) ? skips.items : [],
    nextAfter: Number.isInteger(skips?.nextAfter) ? skips.nextAfter : null,
    total: Number.isInteger(skips?.total) ? skips.total : 0,
  }
}

// ── Интервалы опроса ────────────────────────────────────────────────────────────────────────────────────

/** Пауза до следующего опроса: растёт от 1,5 до 5 с; Retry-After сервера — нижняя граница (не больше минуты). */
export function pollDelay(count, retryAfterSeconds = null) {
  const base = Math.min(5000, 1500 + Math.max(0, count) * 500)
  const hint = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? Math.min(60, retryAfterSeconds) * 1000 : 0
  return Math.max(base, hint)
}

/** Пауза после сбоя опроса: 3, 6, 12, 24, 30 с; Retry-After — нижняя граница. */
export function backoffDelay(failures, retryAfterSeconds = null) {
  const base = Math.min(30_000, 3000 * 2 ** Math.max(0, failures - 1))
  const hint = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? Math.min(60, retryAfterSeconds) * 1000 : 0
  return Math.max(base, hint)
}
