// Разделы «Другой информации» («Раздел [число]») со своими вкладками отчёта «Контур.Фокус» — без React и без браузера: разбор строк, какие
// разделы получают вкладку, какой список под ней, какое число на ней и из какой выгрузки, пояснение под таблицей, ключи строк, статус
// лицензии, ссылка на компанию в Фокусе. Строки разбирает только экран: сервер и внешний API отдают «Другую информацию» текстом, как раньше.
import { TRUNCATION_KEYS, formatAmount, joinNotes, keptOrigin, registryDateOf, sortSources, truncationNote } from './focusDetailsModel.js'
import { formatCalendarDate, sourceKind } from './focusModel.js'

/** Адрес компании в Контур.Фокусе (в конце — ИНН): меняется одной строкой. */
export const FOCUS_COMPANY_URL = 'https://focus.kontur.ru/forward?query='

/** Ссылка на компанию в Фокусе; без ИНН из 10 или 12 цифр — null. */
export function focusCompanyUrl(inn) {
  const value = String(inn ?? '').trim()
  return /^(\d{10}|\d{12})$/.test(value) ? `${FOCUS_COMPANY_URL}${value}` : null
}

/**
 * Разделы по порядку вкладок (после прежних подвкладок): id, название в выгрузке (source), подпись вкладки (title), заголовок карточки
 * (heading) и, если записи раздела есть в расширенных сведениях, ключ их списка (list). Здесь только разделы, у которых вкладка уже есть:
 * строки остальных остаются в «Сводке».
 */
export const SECTIONS = [
  { id: 'checks', source: 'Проверки', title: 'Проверки', heading: 'Проверки' },
  { id: 'leasing', source: 'Лизингополучатель', title: 'Лизинг', heading: 'Лизинг', list: 'leasing' },
  { id: 'permits', source: 'Лицензии', title: 'Лицензии', heading: 'Лицензии', list: 'licenses' },
  { id: 'marks', source: 'Товарные знаки', title: 'Товарные знаки', heading: 'Товарные знаки' },
  { id: 'certs', source: 'Сертификаты и декларации', title: 'Сертификаты', heading: 'Сертификаты и декларации' },
  { id: 'region', source: 'Смена региона', title: 'Смена региона', heading: 'Смена региона' },
  { id: 'pledges', source: 'Залогодатель', title: 'Залоги', heading: 'Залоги' },
]

const normalizeName = (name) => name.toLowerCase().replaceAll('ё', 'е').replace(/\s+/g, ' ').trim()
const BY_NAME = new Map(SECTIONS.map((section) => [normalizeName(section.source), section.id]))
const SECTION_LINE = /^(.+?)\s*\[\s*(\d+)\s*\]$/

/**
 * «Другая информация»: числа разделов со своей вкладкой и остальные строки. Строка без числа, с нулём, с незнакомым названием или
 * повтор раздела остаётся в остальных.
 * @param {string | null | undefined} text report.company.otherInfo
 * @returns {{counts: Record<string, number>, rest: string | null}} rest — прежний текст, если ни одна строка не забрана; null — строк не осталось
 */
export function readOtherInfo(text) {
  const counts = {}
  if (typeof text !== 'string' || text.trim() === '') return { counts, rest: null }
  const kept = []
  for (const line of text.split(/\r?\n/)) {
    const match = SECTION_LINE.exec(line.trim())
    const id = match ? BY_NAME.get(normalizeName(match[1])) : undefined
    const number = match ? Number(match[2]) : 0
    if (id && Number.isSafeInteger(number) && number > 0 && !Object.hasOwn(counts, id)) counts[id] = number
    else kept.push(line)
  }
  if (Object.keys(counts).length === 0) return { counts, rest: text }
  while (kept.length > 0 && kept[0].trim() === '') kept.shift()
  while (kept.length > 0 && kept.at(-1).trim() === '') kept.pop()
  return { counts, rest: kept.join('\n') || null }
}

/**
 * Из какой выгрузки и на какую дату числа разделов: часть реестра расширенных сведений, иначе перенесённое поле отчёта, иначе сам отчёт.
 * @param {import('./focusModel.js').FocusReport} report
 * @param {import('./focusModel.js').FocusDetails | null} details
 * @returns {{kind: 'registry' | 'company', date: string | null}}
 */
export function countOrigin(report, details) {
  if (details?.sources.otherInfo === 'registry') return { kind: 'registry', date: registryDateOf(details, 'otherInfo') }
  return keptOrigin(report, 'company.otherInfo') ?? { kind: sourceKind(report.source), date: report.reportDate }
}

/**
 * Число на вкладке раздела и пояснение под таблицей, когда число реестра и длина списка расходятся.
 * @param {object} input
 * @param {number | null} input.number число из «Другой информации»
 * @param {string | null} input.numberDate дата выгрузки числа
 * @param {{total: number, kind: 'registry' | 'company', date: string | null} | null} input.list список сведений; total — длина до сокращения
 * @returns {{count: number, note: string | null} | null} null — ни числа, ни списка: вкладки нет
 */
export function chooseCount({ number, numberDate, list }) {
  if (number === null) return list ? { count: list.total, note: null } : null
  if (!list) return { count: number, note: null }
  const listWins = list.kind === 'company' && list.date !== null && (numberDate === null || list.date >= numberDate)
  const count = listWins ? list.total : number
  if (list.total === number) return { count, note: null }
  const [named, counted] = [formatAmount(list.total), formatAmount(number)]
  if (list.kind === 'registry' && list.date !== null && list.date === numberDate) {
    return { count, note: list.total < number ? `В выгрузке реестра названы ${named} из ${counted}.` : `Названо ${named}, в счётчике — ${counted}.` }
  }
  const since = numberDate ? ` от ${formatCalendarDate(numberDate)}` : ''
  return { count, note: `По реестру${since} — ${counted}, в списке — ${named}.` }
}

// Список раздела из расширенных сведений: записи, их число до сокращения при загрузке, выгрузка и её дата. Пусто — null.
function listOf(details, key) {
  const rows = details?.[key]
  if (!rows?.length) return null
  const kind = details.sources[key] ?? 'company'
  return {
    rows,
    total: Math.max(rows.length, details.truncated[key] ?? 0),
    kind,
    date: kind === 'registry' ? registryDateOf(details, key) : details.reportDate,
    truncation: truncationNote(details, TRUNCATION_KEYS[key], rows.length),
  }
}

/**
 * Вкладки разделов «Другой информации» в порядке показа: раздел с числом или со списком.
 * @param {import('./focusModel.js').FocusReport} report отчёт с полным текстом «Другой информации»
 * @param {import('./focusModel.js').FocusDetails | null} details
 * @returns {{id: string, title: string, heading: string, count: number, rows: object[] | null, note: string | null,
 *   sources: {kind: 'registry' | 'company', date: string | null}[]}[]} rows = null — записей нет, только число; note — под таблицей
 */
export function sectionTabs(report, details) {
  const { counts } = readOtherInfo(report.company?.otherInfo)
  const origin = countOrigin(report, details)
  return SECTIONS.flatMap(({ id, title, heading, list: key }) => {
    const number = counts[id] ?? null
    const list = key ? listOf(details, key) : null
    const picked = chooseCount({ number, numberDate: origin.date, list })
    if (!picked) return []
    return [{
      id, title, heading, count: picked.count,
      rows: list?.rows ?? null,
      note: list ? joinNotes(list.truncation, picked.note) : null,
      sources: sortSources([...(number === null ? [] : [origin]), ...(list ? [list] : [])]),
    }]
  })
}

// ── Строки таблиц ───────────────────────────────────────────────────────────────────────────────────────

// FNV-1a: коротко и без пробелов — ключ попадает в id и aria-controls раскрытой строки.
function shortHash(text) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0
  return hash.toString(36)
}

/**
 * Ключи строк: хеш содержимого и номер среди одинаковых в порядке файла. Обновление отчёта не раскрывает чужую строку, одинаковые записи не
 * делят ключ.
 * @param {object[]} rows
 * @returns {string[]}
 */
export function rowKeys(rows) {
  const seen = new Map()
  return rows.map((row) => {
    const hash = shortHash(JSON.stringify(row))
    const n = seen.get(hash) ?? 0
    seen.set(hash, n + 1)
    return `${hash}-${n}`
  })
}

// ── Лицензии ────────────────────────────────────────────────────────────────────────────────────────────

const SOON_DAYS = 90
// Непрочитанная как дата ячейка остаётся в примечании строкой «<заголовок столбца>: <значение>» (разбор листа «Лицензии»).
const FOREVER_NOTE = /(^|\n)[^\n:]*окончани[^\n:]*:\s*бессрочн/i
const FOREVER_DATE = '9999-12-31'

/** Лицензия бессрочная — только если так написано в файле: даты окончания нет, а в примечании про неё сказано «Бессрочно». */
export const isForever = (license) => license.endDate === null && FOREVER_NOTE.test(license.note ?? '')

/** Значение сортировки по окончанию: «Бессрочно» позже всех дат, неизвестное — пусто (всегда в конце). */
export const licenseEndValue = (license) => license.endDate ?? (isForever(license) ? FOREVER_DATE : null)

/**
 * Статус лицензии: слово из файла; без слова или при «Действует» уточняет дата окончания.
 * @param {{status: string | null, endDate: string | null, note: string | null}} license
 * @param {string} today «ГГГГ-ММ-ДД»
 * @returns {{title: string, tone: 'good' | 'warn' | 'neutral'} | null} null — ни слова, ни срока
 */
export function licenseStatus(license, today) {
  const word = license.status
  if (word && word.toLowerCase() !== 'действует') return { title: word, tone: 'neutral' }
  if (license.endDate) {
    if (license.endDate < today) return { title: 'Срок истёк', tone: 'neutral' }
    const soon = new Date(Date.parse(`${today}T00:00:00Z`) + SOON_DAYS * 86_400_000).toISOString().slice(0, 10)
    return license.endDate <= soon ? { title: 'Истекает', tone: 'warn' } : { title: 'Действует', tone: 'good' }
  }
  return word || isForever(license) ? { title: 'Действует', tone: 'good' } : null
}
