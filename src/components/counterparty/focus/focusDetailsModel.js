// Модель подвкладок отчёта «Контур.Фокус» — без React: какие подвкладки показать и что под ними написать об источнике, форматы чисел и дат
// таблиц, подписи о сокращённых при загрузке списках. Сами сведения нормализует normalizeDetails (focusModel.js).
import { NO_DATA, hasValue, sourceKind, sourceLabel } from './focusModel.js'

const MINUS = '\u2212'
const NBSP = '\u00a0'
const AMOUNT_FORMAT = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const DASH = '—'

/** Подвкладки в порядке показа. Пустые не показываются (visibleTabs); «Сводка» и «Реквизиты» есть всегда. */
export const FOCUS_TABS = [
  { id: 'summary', title: 'Сводка' },
  { id: 'links', title: 'Связи' },
  { id: 'finance', title: 'Финансы' },
  { id: 'taxes', title: 'Налоги' },
  { id: 'courts', title: 'Суды' },
  { id: 'procurement', title: 'Госзакупки' },
  { id: 'licenses', title: 'СРО' },
  { id: 'requisites', title: 'Реквизиты' },
]

/** Списки связей подвкладки «Связи»: ключ сведений и заголовок таблицы. */
export const LINK_LISTS = [
  ['heads', 'Руководители'],
  ['formerHeads', 'Бывшие руководители'],
  ['founders', 'Учредители и участники'],
  ['shareholders', 'Акционеры'],
  ['formerFounders', 'Бывшие акционеры и бывшие учредители'],
  ['owners', 'Конечные владельцы'],
  ['shares', 'Доля акций в организациях'],
  ['predecessors', 'Предшественники'],
  ['successors', 'Преемники'],
]

/** Госзакупки и госконтракты за 12 месяцев. */
export const PROCUREMENT = [
  ['supplierContracts', 'Участник госконтрактов'],
  ['supplierPurchases', 'Участник госзакупок'],
  ['customerContracts', 'Заказчик госконтрактов'],
  ['customerPurchases', 'Заказчик госзакупок'],
]

/** Строки госзакупок с данными: [{ key, title, amountRub, count }]. */
export function procurementRows(details) {
  if (!details) return []
  return PROCUREMENT.map(([key, title]) => ({ key, title, ...details.procurement[key] })).filter((row) => row.amountRub !== null || row.count !== null)
}

const anyValue = (object) => Object.values(object).some((v) => v !== null)
const hasTaxes = (table) => table.rows.length > 0 || (table.notes?.length ?? 0) > 0

// Есть ли в подвкладке что показать и сколько в ней записей (null — счётчик не нужен).
const PRESENCE = {
  summary: () => ({ has: true, count: null }),
  links: (d) => {
    const count = LINK_LISTS.reduce((sum, [key]) => sum + d[key].length, 0)
    return { has: count > 0, count }
  },
  finance: (d) => ({ has: d.finance.rows.length > 0 || d.finance.notes.length > 0 || anyValue(d.fns), count: null }),
  taxes: (d) => ({ has: hasTaxes(d.taxesPaid) || hasTaxes(d.taxDebts) || d.taxBurden.rows.length > 0, count: null }),
  courts: (d) => {
    const count = d.arbitration.plaintiff.length + d.arbitration.defendant.length
    return { has: count > 0, count }
  },
  procurement: (d) => ({ has: procurementRows(d).length > 0, count: null }),
  licenses: (d) => ({ has: d.sro.length > 0 || anyValue(d.ekg), count: d.sro.length || null }),
  requisites: () => ({ has: true, count: null }),
}

/**
 * Подвкладки с данными в порядке показа.
 * @param {import('./focusModel.js').FocusDetails | null} details нормализованные сведения (normalizeDetails)
 * @returns {{id: string, title: string, count: number | null}[]}
 */
export function visibleTabs(details) {
  return FOCUS_TABS.flatMap(({ id, title }) => {
    if (!details) return id === 'summary' || id === 'requisites' ? [{ id, title, count: null }] : []
    const { has, count } = PRESENCE[id](details)
    return has ? [{ id, title, count }] : []
  })
}

// Какие поля сведений показывает подвкладка (ключи details.sources; «contacts» — и все вложенные «contacts.*»).
const TAB_SOURCE_KEYS = {
  summary: ['procurement', 'lists', 'notes', 'enforcement', 'otherInfo'],
  links: LINK_LISTS.map(([key]) => key),
  finance: ['finance', 'fns'],
  taxes: ['taxesPaid', 'taxDebts', 'taxBurden'],
  courts: ['arbitration'],
  procurement: ['procurement'],
  licenses: ['sro', 'ekg'],
  requisites: [
    'names', 'kpp', 'registration', 'contacts', 'formerAddresses', 'codes', 'taxOffice', 'okvedExtra', 'bankAccounts', 'staff', 'statistics', 'recordDates',
  ],
}
// Подвкладки, где показаны и поля стандартного блока отчёта (статус, реквизиты, показатели).
const STANDARD_TABS = new Set(['summary', 'requisites'])

/** Дата реестровых данных поля: своя (поле перенесено из прежней выгрузки реестра) или дата части реестра. */
export const registryDateOf = (details, key) => details.registryDates[key] ?? details.registryDate

/**
 * Подпись о полях реестра с датой, отличной от даты части: «Реестр от 10.12.2026: адрес, телефоны.». Подписей нет — null.
 * @param {import('./focusModel.js').FocusDetails} details
 * @param {[string, string?][]} entries [ключ details.sources, название поля]; без названия — только дата (подпись под одной таблицей)
 */
export function registryDatesNote(details, entries) {
  const byDate = new Map()
  for (const [key, title] of entries) {
    const date = details.registryDates[key]
    if (!date) continue
    if (!byDate.has(date)) byDate.set(date, [])
    if (title) byDate.get(date).push(title)
  }
  const notes = [...byDate].map(([date, titles]) => `${sourceLabel('registry', date)}${titles.length > 0 ? `: ${titles.join(', ')}` : ''}.`)
  return notes.join(' ') || null
}

// ── Поля стандартного блока из выгрузки с другой датой (report.keptFields) ───────────────────────────────

/** Разделы «Сводки» и «Реквизитов» с полями стандартного блока: [путь, название поля в подписи]. */
export const KEPT_SECTIONS = {
  status: [
    ['company.status', 'статус'], ['company.registeredOn', 'дата образования'], ['company.liquidatedOn', 'дата ликвидации'],
    ['company.staff', 'численность'],
  ],
  checks: [['checks', 'отметки проверки']],
  finance: [['finance.year', 'год'], ['finance.revenue', 'выручка'], ['finance.netProfit', 'чистая прибыль'], ['finance.balance', 'баланс']],
  arbitration: [
    ['arbitration.defendant.count', 'ответчик'], ['arbitration.defendant.amount', 'ответчик'], ['arbitration.plaintiff.count', 'истец'],
    ['arbitration.plaintiff.amount', 'истец'],
  ],
  enforcement: [['enforcement.count', 'количество'], ['enforcement.amount', 'сумма']],
  otherInfo: [['company.otherInfo', 'другая информация']],
  requisites: [
    ['company.registeredOn', 'дата образования'], ['company.liquidatedOn', 'дата ликвидации'], ['company.okvedCode', 'код ОКВЭД'],
    ['company.okvedName', 'вид деятельности'], ['company.smeCategory', 'категория МСП'], ['company.staff', 'численность'],
    ['company.authorizedCapital', 'уставный капитал'],
  ],
}
// Какие из разделов показаны на подвкладке.
const TAB_KEPT_SECTIONS = { summary: ['status', 'checks', 'finance', 'arbitration', 'enforcement', 'otherInfo'], requisites: ['requisites'] }

/** Происхождение поля стандартного блока, перенесённого из выгрузки с другой датой (report.keptFields): { date, kind } или null. */
export function keptOrigin(report, path) {
  const raw = report.keptFields?.[path]
  if (!raw || (raw.kind !== 'registry' && raw.kind !== 'company') || formatDay(raw.date) === DASH) return null
  return { date: raw.date, kind: raw.kind }
}

const shownValue = (report, path) => {
  const value = path.split('.').reduce((node, key) => node?.[key], report)
  return Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined && value !== ''
}

/**
 * Подпись раздела о значениях из выгрузки с другой датой: «Реестр от 10.12.2026» — если из неё все показанные поля раздела, иначе с их
 * перечнем: «Реестр от 10.12.2026: выручка, баланс.». Таких полей нет — null.
 * @param {import('./focusModel.js').FocusReport} report
 * @param {[string, string][]} fields раздел из KEPT_SECTIONS
 */
export function keptNote(report, fields) {
  const groups = new Map()
  let own = false
  for (const [path, title] of fields) {
    const origin = keptOrigin(report, path)
    if (!origin) {
      own ||= shownValue(report, path)
      continue
    }
    const label = sourceLabel(origin.kind, origin.date)
    if (!groups.has(label)) groups.set(label, new Set())
    groups.get(label).add(title)
  }
  if (groups.size === 0) return null
  if (groups.size === 1 && !own) return [...groups.keys()][0]
  return [...groups].map(([label, titles]) => `${label}: ${[...titles].join(', ')}.`).join(' ')
}

/** Источники без повторов в порядке показа: сначала карточка компании, внутри вида — по дате. */
export function sortSources(list) {
  const found = new Map(list.map(({ kind, date }) => [`${kind} ${date ?? ''}`, { kind, date: date ?? null }]))
  return [...found.values()].sort((a, b) => a.kind.localeCompare(b.kind) || String(a.date).localeCompare(String(b.date)))
}

/**
 * Из каких выгрузок и на какую дату данные подвкладки: [{ kind: 'company' | 'registry', date }] без повторов, сначала карточка компании.
 * У вкладок разделов «Другой информации» источники свои — sectionTabs (focusSectionsModel.js).
 * @param {string} tabId
 * @param {import('./focusModel.js').FocusReport} report отчёт с теми строками «Другой информации», что остались в «Сводке»
 * @param {import('./focusModel.js').FocusDetails | null} details
 */
export function tabSources(tabId, report, details) {
  const found = []
  const add = (kind, date) => found.push({ kind, date })
  // Все строки «Другой информации» ушли на свои вкладки (или их нет) — её даты у «Сводки» не называются.
  const noOtherInfo = !hasValue(report.company?.otherInfo)
  if (STANDARD_TABS.has(tabId)) add(sourceKind(report.source), report.reportDate)
  for (const section of TAB_KEPT_SECTIONS[tabId] ?? []) {
    if (noOtherInfo && section === 'otherInfo') continue
    for (const [path] of KEPT_SECTIONS[section]) {
      const origin = keptOrigin(report, path)
      if (origin) add(origin.kind, origin.date)
    }
  }
  if (details) {
    const prefixes = TAB_SOURCE_KEYS[tabId] ?? []
    for (const [key, kind] of Object.entries(details.sources)) {
      if (noOtherInfo && key === 'otherInfo') continue
      if (prefixes.some((p) => key === p || key.startsWith(`${p}.`))) add(kind, kind === 'registry' ? registryDateOf(details, key) : details.reportDate)
    }
  }
  return sortSources(found)
}

// ── Форматы ─────────────────────────────────────────────────────────────────────────────────────────────

/** Число с разделителями разрядов; до двух знаков после запятой; минус — «−». Нет числа — «—». */
export function formatAmount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DASH
  const text = AMOUNT_FORMAT.format(Math.abs(value))
  return value < 0 && text !== '0' ? `${MINUS}${text}` : text
}

export const formatRubles = (value) => (typeof value === 'number' && Number.isFinite(value) ? `${formatAmount(value)}${NBSP}₽` : DASH)
export const formatPercent = (value) => (typeof value === 'number' && Number.isFinite(value) ? `${formatAmount(value)}${NBSP}%` : DASH)

/** Значение таблицы: строка как есть, пустое — «—». */
export const cellText = (value) => (typeof value === 'string' && value.trim() !== '' ? value : DASH)

/** «ГГГГ-ММ» → «ММ.ГГГГ» (период задолженности). */
export function formatPeriod(value) {
  const m = typeof value === 'string' ? /^(\d{4})-(\d{2})$/.exec(value) : null
  return m ? `${m[2]}.${m[1]}` : NO_DATA
}

/** Дата ГГГГ-ММ-ДД → ДД.ММ.ГГГГ; нет даты — «—». */
export function formatDay(value) {
  const m = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  return m ? `${m[3]}.${m[2]}.${m[1]}` : DASH
}

/** Наименования форм бухгалтерской отчётности. */
export const FORM_TITLE = {
  1: 'Форма 1 — бухгалтерский баланс',
  2: 'Форма 2 — отчёт о финансовых результатах',
  3: 'Форма 3 — отчёт об изменениях капитала',
  4: 'Форма 4 — отчёт о движении денежных средств',
  6: 'Форма 6 — отчёт о целевом использовании средств',
}
export const formTitle = (form) => FORM_TITLE[form] ?? `Форма ${form}`

/** Строки финансов по формам: [{ form, title, rows }] в порядке номеров форм. */
export function financeForms(finance) {
  const byForm = new Map()
  for (const row of finance.rows) {
    if (!byForm.has(row.form)) byForm.set(row.form, [])
    byForm.get(row.form).push(row)
  }
  return [...byForm.keys()].sort((a, b) => a - b).map((form) => ({ form, title: formTitle(form), rows: byForm.get(form) }))
}

/** Есть ли у дела что раскрывать: участники, инстанции, аннотация или примечание. */
export function hasCaseDetails(item) {
  return item.plaintiffs.length > 0 || item.defendants.length > 0 || item.thirdParties.length > 0 || item.interestedParties.length > 0
    || item.instances !== null || item.annotation !== null || item.note !== null
}

// ── Сокращённые при загрузке списки ─────────────────────────────────────────────────────────────────────

/**
 * Подпись о сокращённом при загрузке списке: «Показано 300 из 340» — если в сведениях указана исходная длина больше показанной.
 * @param {import('./focusModel.js').FocusDetails} details
 * @param {string[]} keys возможные ключи details.truncated для этого списка
 * @param {number} shown сколько записей в списке
 * @param {string | null} [title] название списка — когда под одной таблицей их несколько
 * @returns {string | null}
 */
export function truncationNote(details, keys, shown, title = null) {
  for (const key of keys) {
    const total = details.truncated[key]
    if (Number.isSafeInteger(total) && total > shown) {
      const head = title ? `${title}: показано` : 'Показано'
      return `${head} ${AMOUNT_FORMAT.format(shown)} из ${AMOUNT_FORMAT.format(total)} — остальное в выгрузке не сохранено.`
    }
  }
  return null
}

/**
 * Подпись о сокращённой оси таблицы (годы, периоды): при сокращении разбор оставляет последние — «Показаны последние 20 из 25 …».
 * @param {import('./focusModel.js').FocusDetails} details
 * @param {string} key ключ details.truncated оси (например, 'finance.years')
 * @param {number} shown сколько значений оси в таблице
 * @param {string} [unit] что считаем: «лет» или «периодов»
 * @returns {string | null}
 */
export function axisTruncationNote(details, key, shown, unit = 'лет') {
  const total = details.truncated[key]
  if (!Number.isSafeInteger(total) || total <= shown) return null
  return `Показаны последние ${AMOUNT_FORMAT.format(shown)} из ${AMOUNT_FORMAT.format(total)} ${unit} — более ранние в выгрузке не сохранены.`
}

/** Несколько подписей в одну (пустые отбрасываются); нет ни одной — null. */
export const joinNotes = (...notes) => notes.filter(Boolean).join(' ') || null

/**
 * Ключи details.truncated части карточки компании — как их пишет разбор (server/osp-api/src/lib/focus/company*.js): имя списка, у вложенных —
 * через точку; у таблиц налогов и финансов — строки (`rows`) и ось (`years` или `periods`). Ключи реестра приходят с префиксом «registry.».
 */
export const TRUNCATION_KEYS = {
  lists: ['lists'],
  phones: ['contacts.phones'],
  emails: ['contacts.emails'],
  sites: ['contacts.sites'],
  heads: ['heads'],
  founders: ['founders'],
  owners: ['owners'],
  okvedExtra: ['okvedExtra'],
  bankAccounts: ['bankAccounts'],
  staff: ['staff'],
  statistics: ['statistics'],
  financeRows: ['finance.rows'],
  financeNotes: ['finance.notes'],
  taxesPaid: ['taxesPaid.rows'],
  taxesPaidNotes: ['taxesPaid.notes'],
  taxDebts: ['taxDebts.rows'],
  taxDebtsNotes: ['taxDebts.notes'],
  taxBurden: ['taxBurden.rows'],
  plaintiff: ['arbitration.plaintiff'],
  defendant: ['arbitration.defendant'],
  leasing: ['leasing'],
  licenses: ['licenses'],
  sro: ['sro'],
  recordDates: ['recordDates'],
  warnings: ['warnings'],
}

// Поля, которые бывают в обеих частях: ключ сведений → ключ в части реестра.
const SHARED_LISTS = { 'contacts.phones': 'phones', 'contacts.sites': 'sites', heads: 'heads', founders: 'founders', lists: 'lists' }
// Списки, которые есть только в реестре.
const REGISTRY_LISTS = ['formerHeads', 'shareholders', 'formerFounders', 'shares', 'foundedCompanies', 'predecessors', 'successors', 'formerAddresses']

/** Ключ details.truncated списка по ключу сведений: у списков реестра и у общих полей, взятых из реестра, — с префиксом «registry.». */
export function truncationKey(details, key) {
  if (REGISTRY_LISTS.includes(key)) return `registry.${key}`
  if (SHARED_LISTS[key] && details.sources[key] === 'registry') return `registry.${SHARED_LISTS[key]}`
  return key
}

/** Подпись о сокращённом списке по ключу сведений (heads, contacts.phones, formerHeads…): ключ берётся той части, из которой список. */
export const listNote = (details, key, shown, title = null) => truncationNote(details, [truncationKey(details, key)], shown, title)

// Ключи сокращений, у которых есть своя подпись рядом с таблицей; остальные — строками в «Замечаниях разбора».
const NOTED_KEYS = new Set([
  ...Object.values(TRUNCATION_KEYS).flat(), 'finance.years', 'taxesPaid.years', 'taxDebts.periods', 'taxBurden.years', 'strings', 'registry.strings',
  'caseTexts', ...Object.values(SHARED_LISTS).map((k) => `registry.${k}`), ...REGISTRY_LISTS.map((k) => `registry.${k}`),
])

// Сокращения без своей таблицы: участники внутри дела и замечания реестровой части (их список на экране — общий с карточкой компании).
const OTHER_TITLE = { 'arbitration.parties': 'Список участников дела сокращён', 'registry.warnings': 'Замечания разбора реестра сокращены' }

// Листы книги карточки компании по ключам «<лист>.columns» (столбцы за пределом разбора; значение — номер самого правого заполненного).
const SHEET_TITLE = {
  summary: 'Сводка и история', finance: 'Финансы', 'arbitration.plaintiff': 'Арбитраж – истец', 'arbitration.defendant': 'Арбитраж – ответчик',
  leasing: 'Лизингополучатель', taxesPaid: 'Налоги и сборы (уплаченные)', taxDebts: 'Налоги и сборы (задолженности)', taxBurden: 'Налоговая нагрузка',
  licenses: 'Лицензии', ekg: 'ЭКГ-рейтинг', sro: 'СРО Нострой',
}

/** Замечания о сокращениях без своего места: длинные значения, непрочитанные столбцы и списки, для которых нет таблицы. */
export function otherTruncationNotes(details) {
  const notes = []
  const strings = (details.truncated.strings ?? 0) + (details.truncated['registry.strings'] ?? 0)
  if (strings > 0) notes.push(`Длинные значения сокращены при загрузке: ${AMOUNT_FORMAT.format(strings)}.`)
  for (const [key, total] of Object.entries(details.truncated)) {
    if (NOTED_KEYS.has(key)) continue
    const sheet = /^(.+)\.columns$/.exec(key)?.[1]
    notes.push(sheet
      ? `Лист «${SHEET_TITLE[sheet] ?? sheet}»: прочитаны не все столбцы, заполненные доходят до ${AMOUNT_FORMAT.format(total)}-го.`
      // Ключ без своей подписи называется как есть.
      : `${OTHER_TITLE[key] ?? `Сокращено при загрузке («${key}»)`}: всего было ${AMOUNT_FORMAT.format(total)}.`)
  }
  return notes
}

/** Подпись о делах, тексты которых не сохранены из-за предела размера; нет — null. */
export function caseTextsNote(details) {
  const total = details.truncated.caseTexts
  return total > 0 ? `Тексты инстанций и аннотаций самых старых дел не сохранены (дел: ${AMOUNT_FORMAT.format(total)}).` : null
}
