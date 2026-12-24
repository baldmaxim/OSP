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
 * @property {CalendarDate} reportDate Дата отчёта (стандартного блока).
 * @property {string | null} refreshWarning Причина, по которой отчёт не обновлён.
 * @property {FocusSource} source Источник отчёта.
 * @property {FocusCompany} company Сведения об организации (fullName — из карточки контрагента).
 * @property {FocusCheck[]} checks Отметки в порядке выгрузки.
 * @property {FocusFinance} finance Показатели за год.
 * @property {{defendant: FocusProceedings, plaintiff: FocusProceedings}} arbitration Арбитраж за 12 месяцев.
 * @property {FocusProceedings} enforcement Исполнительные производства.
 * @property {Record<string, {date: CalendarDate, kind: FocusSourceKind}>} [keptFields] Поля блоков выше, значения которых из выгрузки с
 *   другой датой: путь («finance.revenue», «checks») → дата и вид этой выгрузки.
 * @property {FocusDetails | null} [details] Расширенные сведения из обеих выгрузок; нет — null. Состав — focusDetails в
 *   server/osp-api/src/lib/focusDetailsReport.js и docs/COUNTERPARTIES_API.md §5.1; на экране читаются через normalizeDetails.
 */

/**
 * Расширенные сведения. Все поля необязательны: отсутствующее — null или пустой список. Суммы — числа (единицы — в имени поля), даты — ГГГГ-ММ-ДД.
 * @typedef {object} FocusDetails
 * @property {number | null} version Версия формата части карточки компании.
 * @property {CalendarDate | null} reportDate Дата карточки компании; null — её не загружали.
 * @property {CalendarDate | null} registryDate Дата реестра «Мои контрагенты»; null — реестр этих сведений не записывал.
 * @property {Record<string, FocusSourceKind>} sources Из какой выгрузки взято поле с данными («contacts.phones», «heads», «enforcement»…).
 * @property {string[]} lists Списки, в которые входит организация.
 * @property {{foreign: string | null}} names
 * @property {{authorityCode: string | null, taxAuthorityCode: string | null, taxRegisteredAt: CalendarDate | null}} registration
 * @property {{address: string | null, addressSince: CalendarDate | null, addressFirstRecordAt: CalendarDate | null, phones: string[], emails: string[], sites: string[]}} contacts
 * @property {FocusLink[]} heads Руководители (position — только у карточки компании).
 * @property {FocusLink[]} founders Учредители и участники.
 * @property {{name: string | null, inn: string | null, sharePercent: number | null, since: CalendarDate | null, firstRecordAt: CalendarDate | null}[]} owners
 * @property {{code: string | null, name: string | null}[]} okvedExtra
 * @property {Record<'okpo' | 'okato' | 'oktmo' | 'okopf' | 'okogu' | 'okfs' | 'sfr' | 'pfr' | 'fss' | 'foms', string | null>} codes
 * @property {{bank: string | null, note: string | null}[]} bankAccounts
 * @property {{year: number | null, headcount: number | null, avgSalaryRub: number | null}[]} staff
 * @property {string[]} statistics
 * @property {{year: number | null, incomeThousandRub: number | null, expensesThousandRub: number | null}} fns
 * @property {{years: number[], rows: {form: number, code: string | null, name: string, group: string | null, values: Record<string, number>,
 *   startValues: Record<string, number>}[]}} finance Формы отчётности, тыс. руб.: значения на конец (values) и на начало года (startValues).
 * @property {{years: number[], rows: {name: string, values: Record<string, number>}[], notes: string[]}} taxesPaid Уплаченные налоги, руб.
 * @property {{periods: string[], rows: {name: string, values: Record<string, number>}[], notes: string[]}} taxDebts Задолженность по налогам, руб.
 * @property {{years: number[], rows: {name: string, values: Record<string, string>}[]}} taxBurden Налоговая нагрузка, строки как в выгрузке.
 * @property {{plaintiff: FocusCase[], defendant: FocusCase[]}} arbitration
 * @property {object[]} leasing
 * @property {object[]} licenses
 * @property {object[]} sro
 * @property {{grade: string | null, status: string | null, score: number | null, ecology: number | null, staff: number | null, state: number | null,
 *   sourceUrl: string | null}} ekg
 * @property {{label: string | null, since: CalendarDate | null, firstRecordAt: CalendarDate | null}[]} recordDates
 * @property {FocusLink[]} formerHeads
 * @property {FocusLink[]} shareholders
 * @property {FocusLink[]} formerFounders
 * @property {FocusLink[]} shares Доли в организациях.
 * @property {FocusLink[]} foundedCompanies
 * @property {FocusLink[]} predecessors
 * @property {FocusLink[]} successors
 * @property {{address: string | null, since: CalendarDate | null, firstRecordAt: CalendarDate | null}[]} formerAddresses
 * @property {Record<'supplierContracts' | 'supplierPurchases' | 'customerContracts' | 'customerPurchases', {amountRub: number | null, count: number | null}>} procurement
 * @property {string | null} taxOffice
 * @property {string | null} notes
 * @property {string[]} warnings Замечания разбора файла.
 * @property {Record<string, number>} truncated Исходная длина сокращённых списков (ключи реестра — с префиксом «registry.»).
 * @property {boolean} caseTextsOmitted Инстанции и аннотации дел не переданы (тяжёлый отчёт).
 */

/**
 * @typedef {object} FocusLink
 * @property {string | null} [position]
 * @property {string | null} name
 * @property {string | null} inn
 * @property {string | null} ogrn
 * @property {number | null} sharePercent
 * @property {number | null} amountRub
 * @property {CalendarDate | null} since
 * @property {CalendarDate | null} firstRecordAt
 * @property {string | null} group
 * @property {string | null} note
 */

/**
 * @typedef {object} FocusCase
 * @property {CalendarDate | null} date
 * @property {string | null} number
 * @property {string | null} category
 * @property {number | null} amountRub
 * @property {string | null} status
 * @property {{name: string | null, inn: string | null, ogrn: string | null}[]} plaintiffs
 * @property {{name: string | null, inn: string | null, ogrn: string | null}[]} defendants
 * @property {{name: string | null, inn: string | null, ogrn: string | null}[]} thirdParties
 * @property {{name: string | null, inn: string | null, ogrn: string | null}[]} interestedParties
 * @property {string | null} instances
 * @property {string | null} annotation
 * @property {string | null} note Нераспознанные дата и сумма дела строками «Заголовок: значение».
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
export const SOURCE_KIND_TEXT = { registry: 'Реестр', company: 'Карточка компании' }

/** Вид выгрузки отчёта: «company» — карточка компании, всё остальное (в том числе отчёт без ключа) — реестр. */
export function sourceKind(source) {
  return source && typeof source === 'object' && source.kind === 'company' ? 'company' : 'registry'
}

/** Подпись источника: «Реестр от 18.12.2026» / «Карточка компании от 22.12.2026»; даты нет — без неё. */
export function sourceLabel(kind, date) {
  const label = SOURCE_KIND_TEXT[kind === 'company' ? 'company' : 'registry']
  const day = formatCalendarDate(date)
  return day === NO_DATA ? label : `${label} от ${day}`
}

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const obj = (v) => (isObject(v) ? v : {})
const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const isoDay = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
const isoPeriod = (v) => (typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : null)
const wholeYear = (v) => (Number.isSafeInteger(v) && v >= 1900 && v <= 2200 ? v : null)
const httpsUrl = (v) => (typeof v === 'string' && /^https:\/\/\S+$/i.test(v) ? v : null)
const strings = (v) => (Array.isArray(v) ? v : []).map(text).filter((x) => x !== null)
const nonEmpty = (item) => Object.values(item).some((v) => (Array.isArray(v) ? v.length > 0 : v !== null))
const items = (v, pick) => (Array.isArray(v) ? v : []).filter(isObject).map(pick).filter(nonEmpty)
const axisOf = (v, check) => [...new Set((Array.isArray(v) ? v : []).map(check).filter((x) => x !== null))]

// Таблица по годам или периодам: значения — только по перечисленной оси; строка без наименования не берётся.
function tableOf(raw, { axis, check, pick, withForm = false }) {
  const src = obj(raw)
  const keys = axisOf(src[axis], check)
  const valuesOf = (source) => {
    const values = {}
    for (const key of keys) {
      const value = pick(obj(source)[key])
      if (value !== null) values[key] = value
    }
    return values
  }
  const rows = []
  for (const row of Array.isArray(src.rows) ? src.rows : []) {
    if (!isObject(row)) continue
    const name = text(row.name)
    const form = Number.isSafeInteger(row.form) && row.form >= 1 && row.form <= 9 ? row.form : null
    if (name === null || (withForm && form === null)) continue
    rows.push(withForm
      ? { form, code: text(row.code), name, group: text(row.group), values: valuesOf(row.values), startValues: valuesOf(row.startValues) }
      : { name, values: valuesOf(row.values) })
  }
  return { [axis]: keys, rows }
}

const linkOf = (l) => ({
  name: text(l.name), inn: text(l.inn), ogrn: text(l.ogrn), sharePercent: finite(l.sharePercent), amountRub: finite(l.amountRub), since: isoDay(l.since),
  firstRecordAt: isoDay(l.firstRecordAt), group: text(l.group), note: text(l.note),
})
const partyOf = (p) => ({ name: text(p.name), inn: text(p.inn), ogrn: text(p.ogrn) })
const caseOf = (c) => ({
  date: isoDay(c.date), number: text(c.number), category: text(c.category), amountRub: finite(c.amountRub), status: text(c.status),
  plaintiffs: items(c.plaintiffs, partyOf), defendants: items(c.defendants, partyOf), thirdParties: items(c.thirdParties, partyOf),
  interestedParties: items(c.interestedParties, partyOf), instances: text(c.instances), annotation: text(c.annotation), note: text(c.note),
})
const procurementOf = (p) => ({ amountRub: finite(obj(p).amountRub), count: Number.isSafeInteger(obj(p).count) ? p.count : null })

/**
 * Расширенные сведения отчёта в виде, удобном экрану: любое поле, которого нет или тип которого неверный, — null, любой список — [].
 * Сервер уже отдаёт белый список; здесь та же страховка на стороне экрана (ответ старого сервера, повреждённый ответ).
 * @param {unknown} raw report.details
 * @returns {FocusDetails | null} null — сведений нет.
 */
export function normalizeDetails(raw) {
  if (!isObject(raw)) return null
  const names = obj(raw.names)
  const registration = obj(raw.registration)
  const contacts = obj(raw.contacts)
  const codes = obj(raw.codes)
  const fns = obj(raw.fns)
  const arbitration = obj(raw.arbitration)
  const ekg = obj(raw.ekg)
  const procurement = obj(raw.procurement)
  const truncated = {}
  for (const [key, value] of Object.entries(obj(raw.truncated))) {
    if (Number.isSafeInteger(value) && value >= 0) truncated[key] = value
  }
  const sources = {}
  for (const [key, value] of Object.entries(obj(raw.sources))) {
    if (value === 'registry' || value === 'company') sources[key] = value
  }
  const registryDates = {}
  for (const [key, value] of Object.entries(obj(raw.registryDates))) {
    if (isoDay(value) !== null) registryDates[key] = value
  }
  return {
    version: Number.isSafeInteger(raw.version) ? raw.version : null,
    reportDate: isoDay(raw.reportDate),
    registryDate: isoDay(raw.registryDate),
    registryDates,
    sources,
    kpp: text(raw.kpp),
    lists: strings(raw.lists),
    names: { short: text(names.short), foreign: text(names.foreign) },
    registration: { authorityCode: text(registration.authorityCode), taxAuthorityCode: text(registration.taxAuthorityCode), taxRegisteredAt: isoDay(registration.taxRegisteredAt) },
    contacts: {
      address: text(contacts.address), addressSince: isoDay(contacts.addressSince), addressFirstRecordAt: isoDay(contacts.addressFirstRecordAt),
      phones: strings(contacts.phones), emails: strings(contacts.emails), sites: strings(contacts.sites),
    },
    heads: items(raw.heads, (h) => ({ position: text(h.position), ...linkOf(h) })),
    founders: items(raw.founders, linkOf),
    owners: items(raw.owners, linkOf),
    okvedExtra: items(raw.okvedExtra, (o) => ({ code: text(o.code), name: text(o.name) })),
    codes: Object.fromEntries(['okpo', 'okato', 'oktmo', 'okopf', 'okogu', 'okfs', 'sfr', 'pfr', 'fss', 'foms'].map((k) => [k, text(codes[k])])),
    bankAccounts: items(raw.bankAccounts, (b) => ({ bank: text(b.bank), note: text(b.note) })),
    staff: items(raw.staff, (s) => ({ year: wholeYear(s.year), headcount: finite(s.headcount), avgSalaryRub: finite(s.avgSalaryRub) })),
    statistics: strings(raw.statistics),
    fns: { year: wholeYear(fns.year), incomeThousandRub: finite(fns.incomeThousandRub), expensesThousandRub: finite(fns.expensesThousandRub) },
    finance: { ...tableOf(raw.finance, { axis: 'years', check: wholeYear, pick: finite, withForm: true }), notes: strings(obj(raw.finance).notes) },
    taxesPaid: { ...tableOf(raw.taxesPaid, { axis: 'years', check: wholeYear, pick: finite }), notes: strings(obj(raw.taxesPaid).notes) },
    taxDebts: { ...tableOf(raw.taxDebts, { axis: 'periods', check: isoPeriod, pick: finite }), notes: strings(obj(raw.taxDebts).notes) },
    taxBurden: tableOf(raw.taxBurden, { axis: 'years', check: wholeYear, pick: text }),
    arbitration: { plaintiff: items(arbitration.plaintiff, caseOf), defendant: items(arbitration.defendant, caseOf) },
    leasing: items(raw.leasing, (l) => ({
      number: text(l.number), lessor: text(l.lessor), startDate: isoDay(l.startDate), plannedEndDate: isoDay(l.plannedEndDate), subject: text(l.subject),
      status: text(l.status), endDate: isoDay(l.endDate), endReason: text(l.endReason), lessee: text(l.lessee), sublease: text(l.sublease), note: text(l.note),
    })),
    licenses: items(raw.licenses, (l) => ({
      source: text(l.source), number: text(l.number), registeredAt: isoDay(l.registeredAt), startDate: isoDay(l.startDate), endDate: isoDay(l.endDate),
      status: text(l.status), authority: text(l.authority), activity: text(l.activity), territory: text(l.territory), addresses: text(l.addresses), other: text(l.other),
      note: text(l.note),
    })),
    sro: items(raw.sro, (s) => ({
      regNumber: text(s.regNumber), name: text(s.name), memberStatus: text(s.memberStatus), sroStatus: text(s.sroStatus), registeredAt: isoDay(s.registeredAt),
      endedAt: isoDay(s.endedAt), responsibility: text(s.responsibility), basis: text(s.basis), rightCapital: text(s.rightCapital),
      rightHazardous: text(s.rightHazardous), rightNuclear: text(s.rightNuclear), obligations: text(s.obligations), damageFund: text(s.damageFund),
      contractFund: text(s.contractFund), note: text(s.note),
    })),
    ekg: {
      grade: text(ekg.grade), status: text(ekg.status), score: finite(ekg.score), ecology: finite(ekg.ecology), staff: finite(ekg.staff), state: finite(ekg.state),
      sourceUrl: httpsUrl(ekg.sourceUrl), note: text(ekg.note),
    },
    recordDates: items(raw.recordDates, (r) => ({ label: text(r.label), value: text(r.value), since: isoDay(r.since), firstRecordAt: isoDay(r.firstRecordAt) })),
    formerHeads: items(raw.formerHeads, linkOf),
    shareholders: items(raw.shareholders, linkOf),
    formerFounders: items(raw.formerFounders, linkOf),
    shares: items(raw.shares, linkOf),
    foundedCompanies: items(raw.foundedCompanies, linkOf),
    predecessors: items(raw.predecessors, linkOf),
    successors: items(raw.successors, linkOf),
    formerAddresses: items(raw.formerAddresses, (a) => ({ address: text(a.address), since: isoDay(a.since), firstRecordAt: isoDay(a.firstRecordAt) })),
    procurement: {
      supplierContracts: procurementOf(procurement.supplierContracts),
      supplierPurchases: procurementOf(procurement.supplierPurchases),
      customerContracts: procurementOf(procurement.customerContracts),
      customerPurchases: procurementOf(procurement.customerPurchases),
    },
    taxOffice: text(raw.taxOffice),
    notes: text(raw.notes),
    warnings: strings(raw.warnings),
    truncated,
    caseTextsOmitted: raw.caseTextsOmitted === true,
  }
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
