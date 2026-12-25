// Разделы «Другой информации» («Раздел [число]») со своими вкладками отчёта «Контур.Фокус» — без React и без браузера: разбор строк, какие
// разделы получают вкладку, какой список под ней, какое число на ней и из какой выгрузки, пояснение под таблицей, ключи строк, статус
// лицензии, ссылки контактов, поиск учреждённых юрлиц в портале, ссылка на компанию в Фокусе. Строки разбирает только экран: сервер и внешний
// API отдают «Другую информацию» текстом, как раньше.
import { counterpartySearchIndex, exactCounterparties } from '../../../utils/counterpartySearch.js'
import { phoneHref, splitPhoneExt } from '../../../utils/phoneFormat.js'
import { formatAmount, joinNotes, keptOrigin, listNote, registryDateOf, registryDatesNote, sortSources, truncationKey } from './focusDetailsModel.js'
import { formatCalendarDate } from './focusModel.js'

/** Адрес компании в Контур.Фокусе (в конце — ИНН): меняется одной строкой. */
export const FOCUS_COMPANY_URL = 'https://focus.kontur.ru/forward?query='

/** Ссылка на компанию в Фокусе; без ИНН из 10 или 12 цифр — null. */
export function focusCompanyUrl(inn) {
  const value = String(inn ?? '').trim()
  return /^(\d{10}|\d{12})$/.test(value) ? `${FOCUS_COMPANY_URL}${value}` : null
}

/**
 * Разделы по порядку вкладок (после прежних подвкладок): id, название в выгрузке (source), подпись вкладки (title), заголовок карточки
 * (heading) и, если записи раздела есть в расширенных сведениях, ключ их списка (list). Под «Сайтами» — три списка контактов
 * (CONTACT_KINDS), а число раздела сверяется с одними сайтами. list у «Сайтов» — единственный переключатель переезда контактов из
 * «Реквизитов»: без него таблицы на вкладке нет и прежние подвкладки показывают их, как раньше (withoutSites).
 */
export const SECTIONS = [
  { id: 'checks', source: 'Проверки', title: 'Проверки', heading: 'Проверки' },
  { id: 'leasing', source: 'Лизингополучатель', title: 'Лизинг', heading: 'Лизинг', list: 'leasing' },
  { id: 'permits', source: 'Лицензии', title: 'Лицензии', heading: 'Лицензии', list: 'licenses' },
  { id: 'marks', source: 'Товарные знаки', title: 'Товарные знаки', heading: 'Товарные знаки' },
  { id: 'certs', source: 'Сертификаты и декларации', title: 'Сертификаты', heading: 'Сертификаты и декларации' },
  { id: 'sites', source: 'Сайты', title: 'Сайты', heading: 'Сайты', list: 'contacts.sites' },
  { id: 'region', source: 'Смена региона', title: 'Смена региона', heading: 'Смена региона' },
  { id: 'founded', source: 'Учрежденные юрлица', title: 'Юрлица', heading: 'Учреждённые юрлица', list: 'foundedCompanies' },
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
 * «Другой информации» в карточке компании не бывает (server/osp-api/src/lib/focus/company.js), поэтому своя у отчёта она только из реестра.
 * @param {import('./focusModel.js').FocusReport} report
 * @param {import('./focusModel.js').FocusDetails | null} details
 * @returns {{kind: 'registry' | 'company', date: string | null}}
 */
export function countOrigin(report, details) {
  if (details?.sources.otherInfo === 'registry') return { kind: 'registry', date: registryDateOf(details, 'otherInfo') }
  return keptOrigin(report, 'company.otherInfo') ?? { kind: 'registry', date: report.reportDate }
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

// Выгрузка списка: число записей до сокращения при загрузке, вид выгрузки и её дата.
function originOf(details, key, shown) {
  const kind = details.sources[key] ?? 'company'
  return {
    total: Math.max(shown, details.truncated[truncationKey(details, key)] ?? 0),
    kind,
    date: kind === 'registry' ? registryDateOf(details, key) : details.reportDate,
  }
}

// Список раздела из расширенных сведений: записи, выгрузка, подписи под таблицей и выгрузки под вкладкой. Пусто — null.
function listOf(details, key) {
  const rows = details?.[key]
  if (!rows?.length) return null
  const origin = originOf(details, key, rows.length)
  return { rows, ...origin, notes: [registryDatesNote(details, [[key]]), listNote(details, key, rows.length)], sources: [origin] }
}

/** Контакты вкладки «Сайты» по порядку: вид строки → поле details.contacts, ключ сведений, подпись вида и название списка. */
export const CONTACT_KINDS = {
  site: { field: 'sites', key: 'contacts.sites', label: 'Сайт', list: 'Сайты' },
  email: { field: 'emails', key: 'contacts.emails', label: 'Почта', list: 'Электронная почта' },
  phone: { field: 'phones', key: 'contacts.phones', label: 'Телефон', list: 'Телефоны' },
}

// Сайты, почта и телефоны одной таблицей — и только когда сайты есть. Число раздела сверяется с одними сайтами; источник, дата и сокращение —
// у каждого списка свои.
function contactsOf(details) {
  if (!details?.contacts.sites.length) return null
  const lists = Object.entries(CONTACT_KINDS)
    .map(([kind, { field, key, list }]) => ({ kind, key, list, values: details.contacts[field] }))
    .filter(({ values }) => values.length > 0)
  const origins = lists.map(({ key, values }) => originOf(details, key, values.length))
  return {
    rows: lists.flatMap(({ kind, values }) => values.map((value) => ({ kind, value }))),
    ...origins[0],
    notes: [
      registryDatesNote(details, lists.map(({ key, list }) => [key, list.toLowerCase()])),
      ...lists.map(({ key, list, values }) => listNote(details, key, values.length, list)),
    ],
    sources: origins,
  }
}

/**
 * Сведения для прежних подвкладок: контакты, переехавшие на вкладку «Сайты», убраны вместе с их источниками, датами и пометками
 * сокращений — иначе «Реквизиты» написали бы «Показано 0 из N» и назвали чужую дату. Сайтов нет или вкладка их не берёт (у раздела нет
 * list) — сведения те же.
 * @param {import('./focusModel.js').FocusDetails | null} details
 */
export function withoutSites(details) {
  const taken = SECTIONS.some((section) => section.list === CONTACT_KINDS.site.key)
  if (!taken || !details?.contacts.sites.length) return details
  const kinds = Object.values(CONTACT_KINDS)
  const moved = kinds.map(({ key }) => key)
  const cut = [...moved, ...kinds.map(({ field }) => `registry.${field}`)]
  const drop = (map, keys) => Object.fromEntries(Object.entries(map).filter(([key]) => !keys.includes(key)))
  return {
    ...details,
    contacts: { ...details.contacts, sites: [], emails: [], phones: [] },
    sources: drop(details.sources, moved),
    registryDates: drop(details.registryDates, moved),
    truncated: drop(details.truncated, cut),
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
    const list = key === CONTACT_KINDS.site.key ? contactsOf(details) : key ? listOf(details, key) : null
    const picked = chooseCount({ number, numberDate: origin.date, list })
    if (!picked) return []
    return [{
      id, title, heading, count: picked.count,
      rows: list?.rows ?? null,
      note: list ? joinNotes(...list.notes, picked.note) : null,
      sources: sortSources([...(number === null ? [] : [origin]), ...(list?.sources ?? [])]),
    }]
  })
}

// ── Ссылки контактов ──────────────────────────────────────────────────────────────────────────────────────

const EMAIL = /^[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+$/u
const PHONE = /^\+?[\d\s()-]+$/
const HOST = /^[a-z0-9._-]+$/i

// Похоже ли на номер (без добавочного): лишнее число в скобках на конце, слишком короткая или длинная запись — нет.
function isPhoneNumber(number) {
  const compact = number.replace(/^\+\s+/, '+')
  if (!PHONE.test(compact) || /\d\s*\(\d+\)$/.test(compact)) return false
  const digits = compact.replace(/\D/g, '')
  if (compact.startsWith('+7')) return digits.length === 11
  if (compact.startsWith('+')) return digits.length >= 8 && digits.length <= 15
  return (digits.length >= 5 && digits.length <= 7) || digits.length === 10 || (digits.length === 11 && /^[78]/.test(digits))
}

// Адрес со схемой — только http и https; домен без схемы (так в выгрузке) проверяется как «https://<значение>».
function siteHref(text) {
  if (/\s/.test(text)) return null
  const withScheme = /^https?:\/\//i.test(text)
  // «домен:порт» — не схема.
  if (!withScheme && /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) return null
  try {
    const url = new URL(withScheme ? text : `https://${text}`)
    // «имя@домен» — не сайт; без схемы и без точки в имени узла — просто слово.
    if (url.username || url.password || !HOST.test(url.hostname) || (!withScheme && !url.hostname.includes('.'))) return null
    return url.href
  } catch {
    return null
  }
}

/**
 * Ссылка контакта вкладки «Сайты»: сайт — http(s), почта — mailto:, телефон — tel:. Не разобралось — null (значение показывается текстом).
 * @param {'site' | 'email' | 'phone'} kind
 * @param {string} value значение из выгрузки
 */
export function contactHref(kind, value) {
  const text = String(value ?? '').trim()
  if (kind === 'site') return siteHref(text)
  if (kind === 'email') return EMAIL.test(text) ? `mailto:${text}` : null
  // Ссылка — как в «Общей информации» той же карточки: добавочный набирается после паузы.
  return isPhoneNumber(splitPhoneExt(text).number) ? phoneHref(text) : null
}

// ── «В портале» у учреждённых юрлиц ───────────────────────────────────────────────────────────────────────

/**
 * С каким текстом открыть «Контрагентов»: ИНН, найденный там первой ступенью поиска, иначе название; null — в портале компании нет.
 * portal = null (список контрагентов ещё не прочитан или не прочитался) — искать предлагают у всех, по названию.
 * @param {{name: string | null, inn: string | null}[]} rows
 * @param {{name: string, inn: string | null}[] | null} portal неудалённые контрагенты
 * @returns {(string | null)[]} по одному на строку
 */
export function portalQueries(rows, portal) {
  if (!portal) return rows.map((row) => row.name ?? row.inn)
  const indexes = new Map(portal.map((cp) => [cp, counterpartySearchIndex(cp)]))
  const found = (query) => !!query && (exactCounterparties(portal, query, (cp) => indexes.get(cp))?.length ?? 0) > 0
  return rows.map((row) => (found(row.inn) ? row.inn : found(row.name) ? row.name : null))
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
