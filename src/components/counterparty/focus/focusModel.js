/**
 * @typedef {'no-inn' | 'empty' | 'loading' | 'unavailable' | 'forbidden' | 'unsupported' | 'error' | 'ready'} FocusState
 * @typedef {'critical' | 'warning' | 'positive' | 'neutral'} FocusCheckTone
 * @typedef {string} CalendarDate Дата в формате YYYY-MM-DD.
 * @typedef {string} Rubles Десятичная строка в рублях без разделителей групп, с точкой перед дробью.
 */

/**
 * @typedef {'registry' | 'company'} FocusSourceKind Вид выгрузки: реестр «Мои контрагенты» или карточка одной компании.
 */

/**
 * @typedef {object} FocusSource
 * @property {string} fileName Имя файла в реестре.
 * @property {string} sheet Название листа.
 * @property {number} row Номер строки файла.
 * @property {FocusSourceKind} [kind] Вид выгрузки; нет значения (отчёт старого сервера) — реестр.
 * @property {string} importedAt Отметка времени в формате ISO 8601 с часовым поясом.
 */

/**
 * @typedef {object} FocusCompany
 * @property {string | null} name Наименование из карточки контрагента.
 * @property {string | null} inn ИНН карточки с ведущими нулями.
 * @property {string | null} kpp КПП карточки с ведущими нулями.
 * @property {string | null} ogrn ОГРН или ОГРНИП карточки с ведущими нулями.
 * @property {string | null} status Полный внешний статус организации.
 * @property {CalendarDate | null} registeredOn Дата образования.
 * @property {CalendarDate | null} liquidatedOn Дата ликвидации.
 * @property {string | null} okvedCode Код ОКВЭД.
 * @property {string | null} okvedName Вид деятельности.
 * @property {string | null} smeCategory Категория МСП.
 * @property {number | null} staff Среднесписочная численность в людях.
 * @property {Rubles | null} authorizedCapital Уставный капитал.
 * @property {string | null} otherInfo Другая информация с переносами строк.
 */

/**
 * @typedef {object} FocusCheck
 * @property {string} text Текст отметки из выгрузки.
 * @property {FocusCheckTone} tone Тон и приоритет отметки.
 */

/**
 * @typedef {object} FocusFinance
 * @property {number | null} year Год финансовых показателей.
 * @property {Rubles | null} revenue Выручка.
 * @property {Rubles | null} netProfit Чистая прибыль со знаком.
 * @property {Rubles | null} balance Баланс.
 */

/**
 * @typedef {object} FocusProceedings
 * @property {number | null} count Число дел или производств.
 * @property {Rubles | null} amount Сумма требований или исполнительных производств.
 */

/**
 * @typedef {object} FocusReport
 * @property {CalendarDate} reportDate Дата отчёта.
 * @property {string | null} refreshWarning Причина, по которой отчёт не обновлён.
 * @property {FocusSource} source Источник отчёта.
 * @property {FocusCompany} company Сведения об организации.
 * @property {FocusCheck[]} checks Отметки в порядке выгрузки.
 * @property {FocusFinance} finance Показатели за год.
 * @property {{defendant: FocusProceedings, plaintiff: FocusProceedings}} arbitration Арбитраж за 12 месяцев.
 * @property {FocusProceedings} enforcement Исполнительные производства.
 * @property {FocusDetails | null} [details] Расширенные сведения из детальной выгрузки (карточки компании); нет — null. Состав — focusDetails в
 *   server/osp-api/src/lib/focusDetailsReport.js и docs/COUNTERPARTIES_API.md §5; на экране читаются через normalizeDetails.
 */

/**
 * Расширенные сведения. Все поля необязательны: отсутствующее — null или пустой список. Суммы — числа (единицы — в имени поля), даты — ГГГГ-ММ-ДД.
 * @typedef {object} FocusDetails
 * @property {1 | number | null} version Версия формата.
 * @property {CalendarDate | null} reportDate Дата сведений: своя, не всегда равна дате отчёта (реестр мог выйти позже карточки).
 * @property {string[]} lists Списки, в которые входит организация.
 * @property {{foreign: string | null}} names
 * @property {{authorityCode: string | null, taxAuthorityCode: string | null, taxRegisteredAt: CalendarDate | null}} registration
 * @property {{address: string | null, addressSince: CalendarDate | null, phones: string[], emails: string[], sites: string[]}} contacts
 * @property {{position: string | null, name: string | null, inn: string | null, since: CalendarDate | null}[]} heads
 * @property {{name: string | null, inn: string | null, ogrn: string | null, sharePercent: number | null, amountRub: number | null, since: CalendarDate | null}[]} founders
 * @property {{name: string | null, inn: string | null, sharePercent: number | null}[]} owners
 * @property {{code: string | null, name: string | null}[]} okvedExtra
 * @property {Record<'okpo' | 'okato' | 'oktmo' | 'okopf' | 'okogu' | 'okfs' | 'sfr', string | null>} codes
 * @property {{bank: string | null, note: string | null}[]} bankAccounts
 * @property {{year: number | null, headcount: number | null, avgSalaryRub: number | null}[]} staff
 * @property {string[]} statistics
 * @property {{year: number | null, incomeThousandRub: number | null, expensesThousandRub: number | null}} fns
 * @property {{years: number[], rows: {form: number, code: string | null, name: string, values: Record<string, number>}[]}} finance Формы 1–2, тыс. руб.
 * @property {{years: number[], rows: {name: string, values: Record<string, number>}[]}} taxesPaid Уплаченные налоги, руб.
 * @property {{periods: string[], rows: {name: string, values: Record<string, number>}[]}} taxDebts Задолженность по налогам, руб. (периоды ГГГГ-ММ).
 * @property {{years: number[], rows: {name: string, values: Record<string, string>}[]}} taxBurden Налоговая нагрузка, строки как в выгрузке.
 * @property {{plaintiff: FocusCase[], defendant: FocusCase[]}} arbitration
 * @property {object[]} leasing
 * @property {object[]} licenses
 * @property {object[]} sro
 * @property {{grade: string | null, status: string | null, score: number | null, ecology: number | null, staff: number | null, state: number | null}} ekg
 * @property {string[]} warnings Замечания разбора файла.
 * @property {Record<string, number>} truncated Исходная длина сокращённых списков.
 */

/**
 * @typedef {object} FocusCase
 * @property {CalendarDate | null} date
 * @property {string | null} number
 * @property {string | null} category
 * @property {number | null} amountRub
 * @property {string | null} status
 */

export const NO_DATA = 'Нет данных'
export const FOCUS_STATE_TEXT = {
  'no-inn': 'В карточке не указан ИНН. Он нужен для сопоставления с отчётом.',
  empty: 'В общем реестре пока нет отчёта Контур.Фокуса.',
  loading: 'Загружаем отчёт…',
  unavailable: 'Карточка недоступна: возможно, её уже удалили.',
  forbidden: 'Нет прав на просмотр отчёта Контур.Фокуса.',
  unsupported: 'Отчёты Контур.Фокуса доступны в новом портале.',
  error: 'Не удалось прочитать отчёт Контур.Фокуса.',
}

const CHECK_PRIORITY = { critical: 0, warning: 1, positive: 2, neutral: 3 }
const INITIAL_CHECK_COUNT = 3
const SPACE = '\u00a0'
const MONEY_PATTERN = /^(-?)(\d+)(?:\.(\d+))?$/
const NUMBER_FORMAT = new Intl.NumberFormat('ru-RU')
const COMPACT_FRACTION_DIGITS = 2
// С этого значения округление в текущей единице даёт 1 000.
const COMPACT_UNIT_LIMIT = 1000 - 0.5 * 10 ** -COMPACT_FRACTION_DIGITS
const COMPACT_FORMAT = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: COMPACT_FRACTION_DIGITS })
const SMALL_AMOUNT_FORMAT = new Intl.NumberFormat('ru-RU', { maximumSignificantDigits: 3 })
const PLURAL_RULES = new Intl.PluralRules('ru-RU')
const IMPORTED_AT_FORMAT = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

// ── Источник отчёта и расширенные сведения ─────────────────────────────────────────────────────────────

/** @type {Record<FocusSourceKind, string>} */
export const SOURCE_KIND_TEXT = { registry: 'По реестру', company: 'По карточке компании' }

/** Вид выгрузки отчёта: «company» — карточка компании, всё остальное (в том числе отчёт без ключа) — реестр. */
export function sourceKind(source) {
  return source && typeof source === 'object' && source.kind === 'company' ? 'company' : 'registry'
}

/** Метка источника: «По карточке компании от 22.12.2026» / «По реестру от 18.12.2026»; даты нет — без неё. */
export function sourceNote(report) {
  const label = SOURCE_KIND_TEXT[sourceKind(report?.source)]
  const date = formatCalendarDate(report?.reportDate)
  return date === NO_DATA ? label : `${label} от ${date}`
}

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const isoDay = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
const isoPeriod = (v) => (typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : null)
const wholeYear = (v) => (Number.isSafeInteger(v) && v >= 1900 && v <= 2200 ? v : null)
const strings = (v) => (Array.isArray(v) ? v : []).map(text).filter((x) => x !== null)
const nonEmpty = (item) => Object.values(item).some((v) => v !== null)
const items = (v, pick) => (Array.isArray(v) ? v : []).filter(isObject).map(pick).filter(nonEmpty)
const axisOf = (v, check) => [...new Set((Array.isArray(v) ? v : []).map(check).filter((x) => x !== null))]

// Таблица по годам или периодам: значения — только по перечисленной оси; строка без наименования не берётся.
function tableOf(raw, { axis, check, pick, withForm = false }) {
  const src = isObject(raw) ? raw : {}
  const keys = axisOf(src[axis], check)
  const rows = []
  for (const row of Array.isArray(src.rows) ? src.rows : []) {
    if (!isObject(row)) continue
    const name = text(row.name)
    const form = Number.isSafeInteger(row.form) && row.form >= 1 && row.form <= 9 ? row.form : null
    if (name === null || (withForm && form === null)) continue
    const values = {}
    for (const key of keys) {
      const value = pick(isObject(row.values) ? row.values[key] : undefined)
      if (value !== null) values[key] = value
    }
    rows.push(withForm ? { form, code: text(row.code), name, values } : { name, values })
  }
  return { [axis]: keys, rows }
}

const caseOf = (c) => ({ date: isoDay(c.date), number: text(c.number), category: text(c.category), amountRub: finite(c.amountRub), status: text(c.status) })

/**
 * Расширенные сведения отчёта в виде, удобном экрану: любое поле, которого нет или тип которого неверный, — null, любой список — [].
 * Сервер уже отдаёт белый список; здесь та же страховка на стороне экрана (ответ старого сервера, повреждённый ответ).
 * @param {unknown} raw report.details
 * @returns {FocusDetails | null} null — сведений нет.
 */
export function normalizeDetails(raw) {
  if (!isObject(raw)) return null
  const names = isObject(raw.names) ? raw.names : {}
  const registration = isObject(raw.registration) ? raw.registration : {}
  const contacts = isObject(raw.contacts) ? raw.contacts : {}
  const codes = isObject(raw.codes) ? raw.codes : {}
  const fns = isObject(raw.fns) ? raw.fns : {}
  const arbitration = isObject(raw.arbitration) ? raw.arbitration : {}
  const ekg = isObject(raw.ekg) ? raw.ekg : {}
  const truncated = {}
  for (const [key, value] of Object.entries(isObject(raw.truncated) ? raw.truncated : {})) {
    if (Number.isSafeInteger(value) && value >= 0) truncated[key] = value
  }
  return {
    version: Number.isSafeInteger(raw.version) ? raw.version : null,
    reportDate: isoDay(raw.reportDate),
    lists: strings(raw.lists),
    names: { foreign: text(names.foreign) },
    registration: { authorityCode: text(registration.authorityCode), taxAuthorityCode: text(registration.taxAuthorityCode), taxRegisteredAt: isoDay(registration.taxRegisteredAt) },
    contacts: {
      address: text(contacts.address), addressSince: isoDay(contacts.addressSince), phones: strings(contacts.phones), emails: strings(contacts.emails), sites: strings(contacts.sites),
    },
    heads: items(raw.heads, (h) => ({ position: text(h.position), name: text(h.name), inn: text(h.inn), since: isoDay(h.since) })),
    founders: items(raw.founders, (f) => ({ name: text(f.name), inn: text(f.inn), ogrn: text(f.ogrn), sharePercent: finite(f.sharePercent), amountRub: finite(f.amountRub), since: isoDay(f.since) })),
    owners: items(raw.owners, (o) => ({ name: text(o.name), inn: text(o.inn), sharePercent: finite(o.sharePercent) })),
    okvedExtra: items(raw.okvedExtra, (o) => ({ code: text(o.code), name: text(o.name) })),
    codes: { okpo: text(codes.okpo), okato: text(codes.okato), oktmo: text(codes.oktmo), okopf: text(codes.okopf), okogu: text(codes.okogu), okfs: text(codes.okfs), sfr: text(codes.sfr) },
    bankAccounts: items(raw.bankAccounts, (b) => ({ bank: text(b.bank), note: text(b.note) })),
    staff: items(raw.staff, (s) => ({ year: wholeYear(s.year), headcount: finite(s.headcount), avgSalaryRub: finite(s.avgSalaryRub) })),
    statistics: strings(raw.statistics),
    fns: { year: wholeYear(fns.year), incomeThousandRub: finite(fns.incomeThousandRub), expensesThousandRub: finite(fns.expensesThousandRub) },
    finance: tableOf(raw.finance, { axis: 'years', check: wholeYear, pick: finite, withForm: true }),
    taxesPaid: tableOf(raw.taxesPaid, { axis: 'years', check: wholeYear, pick: finite }),
    taxDebts: tableOf(raw.taxDebts, { axis: 'periods', check: isoPeriod, pick: finite }),
    taxBurden: tableOf(raw.taxBurden, { axis: 'years', check: wholeYear, pick: text }),
    arbitration: { plaintiff: items(arbitration.plaintiff, caseOf), defendant: items(arbitration.defendant, caseOf) },
    leasing: items(raw.leasing, (l) => ({
      number: text(l.number), lessor: text(l.lessor), startDate: isoDay(l.startDate), plannedEndDate: isoDay(l.plannedEndDate), subject: text(l.subject),
      status: text(l.status), endDate: isoDay(l.endDate), endReason: text(l.endReason),
    })),
    licenses: items(raw.licenses, (l) => ({
      source: text(l.source), number: text(l.number), registeredAt: isoDay(l.registeredAt), startDate: isoDay(l.startDate), endDate: isoDay(l.endDate),
      status: text(l.status), authority: text(l.authority), activity: text(l.activity),
    })),
    sro: items(raw.sro, (s) => ({
      regNumber: text(s.regNumber), name: text(s.name), memberStatus: text(s.memberStatus), sroStatus: text(s.sroStatus), registeredAt: isoDay(s.registeredAt),
      endedAt: isoDay(s.endedAt), responsibility: text(s.responsibility),
    })),
    ekg: { grade: text(ekg.grade), status: text(ekg.status), score: finite(ekg.score), ecology: finite(ekg.ecology), staff: finite(ekg.staff), state: finite(ekg.state) },
    warnings: strings(raw.warnings),
    truncated,
  }
}

/**
 * Заголовок группы расширенных сведений: «Расширенные сведения»; у сведений своей даты (реестр вышел позже карточки или наоборот) —
 * «Расширенные сведения на 22.12.2026».
 * @param {FocusDetails | null} details
 * @param {CalendarDate | null | undefined} reportDate дата отчёта
 */
export function detailsHeading(details, reportDate) {
  const own = details?.reportDate
  return own && own !== reportDate ? `Расширенные сведения на ${formatCalendarDate(own)}` : 'Расширенные сведения'
}

export function hasValue(value) {
  return value != null && (typeof value !== 'string' || value.trim() !== '')
}

/**
 * Состояние вкладки. Какое оно, решает сервер (нет ИНН, нет отчёта, отчёт есть); без переданного статуса его определяет
 * наличие отчёта.
 * @param {{status?: FocusState, report?: FocusReport | null}} props
 * @returns {FocusState}
 */
export function getFocusState({ status, report }) {
  if (status === 'ready') return report ? 'ready' : 'empty'
  if (typeof status === 'string' && Object.hasOwn(FOCUS_STATE_TEXT, status)) return status
  return report ? 'ready' : 'empty'
}

/** @param {FocusCheck[] | null} [checks] */
export function getVisibleChecks(checks, expanded = false) {
  const sorted = (Array.isArray(checks) ? checks : [])
    .map((check) => {
      const tone = check?.tone
      if (typeof tone === 'string' && Object.hasOwn(CHECK_PRIORITY, tone)) return check
      return { ...check, tone: 'neutral' }
    })
    .sort((a, b) => CHECK_PRIORITY[a.tone] - CHECK_PRIORITY[b.tone])
  return {
    visible: expanded ? sorted : sorted.slice(0, INITIAL_CHECK_COUNT),
    extraCount: Math.max(0, sorted.length - INITIAL_CHECK_COUNT),
  }
}

function moneyParts(value) {
  return typeof value === 'string' ? MONEY_PATTERN.exec(value) : null
}

export function formatExactMoney(value) {
  const parts = moneyParts(value)
  if (!parts) return NO_DATA
  const [, sign, whole, fraction] = parts
  const rubles = whole.replace(/\B(?=(\d{3})+$)/g, SPACE)
  return `${sign ? '−' : ''}${rubles}${fraction ? `,${fraction}` : ''}${SPACE}₽`
}

export function formatCompactMoney(value) {
  const parts = moneyParts(value)
  if (!parts) return NO_DATA
  if (!/[1-9]/.test(value)) return `0${SPACE}₽`

  const amount = Math.abs(Number(value))
  const sign = parts[1] ? '−' : ''
  const [divisor, unit] = amount / 1e6 >= COMPACT_UNIT_LIMIT
    ? [1e9, 'млрд']
    : amount / 1e3 >= COMPACT_UNIT_LIMIT
      ? [1e6, 'млн']
      : [1e3, 'тыс.']
  const scaled = amount / divisor
  if (!Number.isFinite(scaled) || scaled === 0) return formatExactMoney(value)

  const formatter = amount < 1e3 ? SMALL_AMOUNT_FORMAT : COMPACT_FORMAT
  return `${sign}${formatter.format(scaled)}${SPACE}${unit}${SPACE}₽`
}

export function isNegativeMoney(value) {
  return moneyParts(value)?.[1] === '-' && /[1-9]/.test(value)
}

export function formatCalendarDate(value) {
  const parts = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  return parts ? `${parts[3]}.${parts[2]}.${parts[1]}` : NO_DATA
}

export function formatImportedAt(value) {
  if (typeof value !== 'string' || !value.trim()) return NO_DATA
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? NO_DATA : IMPORTED_AT_FORMAT.format(date)
}

export function financeHeading(year) {
  return Number.isInteger(year) ? `Финансы за ${year} год` : 'Финансы · год не указан'
}

export function formatNumber(value) {
  return Number.isInteger(value) ? NUMBER_FORMAT.format(value) : NO_DATA
}

function formatCount(value, forms) {
  if (!Number.isInteger(value)) return NO_DATA
  return `${NUMBER_FORMAT.format(value)} ${forms[PLURAL_RULES.select(value)]}`
}

export function formatCaseCount(value) {
  return formatCount(value, { one: 'дело', few: 'дела', many: 'дел' })
}

export function formatStaffCount(value) {
  return formatCount(value, { one: 'сотрудник', few: 'сотрудника', many: 'сотрудников' })
}
